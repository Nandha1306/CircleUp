import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MediaError } from './errors.js';
import { contentHash, imageType, type PrivateObjects } from './objects.js';
import { PolicyStore, type PolicyContext } from './policies.js';
import { lockPolicies, transaction } from './transaction.js';

interface PhotoRow {
  id: string;
  group_id: string;
  uploader_id: string;
  bytes: string;
  content_type: string;
  object_key: string;
  upload_token: string;
  status: string;
  expires_at: Date;
  uploaded_at: Date | null;
  uploaded_bytes: string | null;
  content_hash: string | null;
}

/** Receives uploads and submits them for image checks. */
export class UploadStore {
  constructor(
    readonly pool: Pool,
    private objects: PrivateObjects,
    private now = () => new Date(),
  ) {}

  /** Check that the database tables and private storage are available. */
  async ready() {
    await this.pool.query(
      'SELECT uploaded_bytes, content_hash, storage_cleanup_pending FROM media.photo_reservations LIMIT 0',
    );

    await this.pool.query('SELECT actor_id FROM media.completion_receipts LIMIT 0');
    await this.objects.ready();
  }

  /** Load the current limits and refuse uploads when media is turned off. */
  private async policy(client: PoolClient, context: PolicyContext) {
    await lockPolicies(client);
    const policy = await new PolicyStore(this.pool).effective(client, context);
    if (!policy.enabled) throw new MediaError(403, 'MEDIA_DISABLED', 'Media uploads are disabled');
    return policy;
  }

  /** Find and lock the uploader's own reservation. */
  private async photo(
    client: PoolClient,
    user: string,
    group: string,
    photo: string,
  ): Promise<PhotoRow> {
    // Keep the same album-before-photo order as reservation expiry. Holding the
    // album lock through I/O trades per-group throughput for simple accounting.
    await client.query('SELECT group_id FROM media.albums WHERE group_id = $1 FOR UPDATE', [group]);

    const result = await client.query<PhotoRow>(
      `SELECT * FROM media.photo_reservations
      WHERE id = $1 AND group_id = $2 AND uploader_id = $3 FOR UPDATE`,
      [photo, group, user],
    );

    if (!result.rowCount)
      throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo reservation not found');
    return result.rows[0];
  }

  /** Refuse a reservation that has expired or was already used. */
  private active(row: PhotoRow) {
    if (row.status !== 'reserved' || row.expires_at <= this.now()) {
      throw new MediaError(
        409,
        'RESERVATION_EXPIRED',
        'Reservation is no longer available for upload',
      );
    }
  }

  /** Check the uploaded bytes against the reservation, then store them privately. */
  async upload(
    user: string,
    group: string,
    photo: string,
    token: string,
    type: string,
    bytes: Buffer,
    context: PolicyContext,
  ) {
    await transaction(this.pool, async client => {
      const policy = await this.policy(client, context);
      const row = await this.photo(client, user, group, photo);
      if (row.upload_token !== token)
        throw new MediaError(403, 'INVALID_UPLOAD_TOKEN', 'Upload token is invalid');
      this.active(row);
      if (bytes.length > policy.imageMaxBytes)
        throw new MediaError(413, 'IMAGE_TOO_LARGE', 'Actual image size exceeds policy');
      if (Number(row.bytes) !== bytes.length)
        throw new MediaError(
          409,
          'UPLOAD_SIZE_MISMATCH',
          'Actual bytes differ from the reservation',
        );
      if (row.content_type !== type || imageType(bytes) !== type)
        throw new MediaError(
          415,
          'UNSUPPORTED_IMAGE_TYPE',
          'Image bytes and declared type must match',
        );
      const hash = contentHash(bytes);
      if (row.content_hash && row.content_hash !== hash)
        throw new MediaError(409, 'UPLOAD_MISMATCH', 'Original bytes cannot be changed');
      // Bytes are immutable and private. If COMMIT fails, an identical retry
      // can reuse the object; expiry cleanup will reclaim an abandoned object.
      await this.objects.put(row.object_key, bytes);

      await client.query(
        `UPDATE media.photo_reservations SET uploaded_bytes = $2,
        content_hash = $3, uploaded_at = COALESCE(uploaded_at, $4) WHERE id = $1`,
        [photo, bytes.length, hash, this.now()],
      );
    });
  }

  /** Submit an uploaded photo for image checks. A repeated request is safe. */
  async complete(
    user: string,
    group: string,
    photo: string,
    key: string,
    context: PolicyContext,
    requestId: string,
  ) {
    return transaction(this.pool, async client => {
      const policy = await this.policy(client, context);

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `completePhoto:${user}:${key}`,
      ]);

      const row = await this.photo(client, user, group, photo);

      const receipt = await client.query(
        `SELECT * FROM media.completion_receipts
        WHERE actor_id = $1 AND idempotency_key = $2`,
        [user, key],
      );

      if (
        receipt.rowCount &&
        (receipt.rows[0].group_id !== group || receipt.rows[0].photo_id !== photo)
      ) {
        throw new MediaError(409, 'IDEMPOTENCY_MISMATCH', 'Key already used for a different photo');
      }

      if (row.status === 'deleted')
        throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');
      // Authorization and current policy still run before replaying a receipt.
      if (receipt.rowCount) return receipt.rows[0].response as { id: string; status: 'submitted' };
      const response = { id: photo, status: 'submitted' as const };

      if (!['submitted', 'ready', 'rejected'].includes(row.status)) {
        this.active(row);
        if (!row.uploaded_at)
          throw new MediaError(409, 'UPLOAD_REQUIRED', 'Upload bytes before completing');
        if (Number(row.uploaded_bytes) > policy.imageMaxBytes)
          throw new MediaError(409, 'IMAGE_POLICY_CHANGED', 'Image exceeds the current policy');
        const bytes = await this.objects.read(row.object_key);

        if (
          !bytes ||
          bytes.length !== Number(row.bytes) ||
          contentHash(bytes) !== row.content_hash ||
          imageType(bytes) !== row.content_type
        ) {
          throw new MediaError(
            409,
            'UPLOAD_INCOMPLETE',
            'Private original is missing or inconsistent',
          );
        }

        // Reserved bytes already count toward quota. Completion moves those
        // bytes to used, even if an admin lowered the group cap in the meantime.
        await client.query(
          `UPDATE media.albums SET reserved_bytes = reserved_bytes - $2,
          used_bytes = used_bytes + $2 WHERE group_id = $1`,
          [group, row.bytes],
        );

        await client.query(
          "UPDATE media.photo_reservations SET status = 'submitted', completed_at = $2 WHERE id = $1",
          [photo, this.now()],
        );

        const event = {
          id: randomUUID(),
          type: 'photo.submitted',
          version: 1,
          source: 'media',
          occurredAt: this.now().toISOString(),
          subject: group,
          requestId,
          data: { groupId: group, photoId: photo },
        };

        await client.query('INSERT INTO media.outbox(id, event) VALUES ($1, $2)', [
          event.id,
          event,
        ]);
      }

      await client.query(
        `INSERT INTO media.completion_receipts(actor_id,idempotency_key,group_id,photo_id,response)
        VALUES ($1,$2,$3,$4,$5)`,
        [user, key, group, photo, response],
      );

      return response;
    });
  }

  /** Delete stored files for expired, rejected and deleted photos. */
  async cleanupExpired(groupId?: string) {
    // Only terminal expired/rejected/deleted rows are eligible. Failed deletes keep their marker
    // for the next sweep; deleting twice is harmless after a lost DB response.
    const rows = await this.pool.query(
      `SELECT id, object_key, status FROM media.photo_reservations
      WHERE status IN ('expired','rejected','deleted') AND storage_cleanup_pending AND ($1::uuid IS NULL OR group_id = $1)
      ORDER BY id LIMIT 100`,
      [groupId ?? null],
    );

    let failed = false;

    for (const row of rows.rows) {
      try {
        await this.objects.remove(row.object_key);

        if (row.status === 'rejected' || row.status === 'deleted') {
          const base = row.object_key.slice(0, -'original'.length);
          await this.objects.remove(base + 'approved');
          await this.objects.remove(base + 'thumbnail');
        }

        await this.pool.query(
          'UPDATE media.photo_reservations SET storage_cleanup_pending = false WHERE id = $1 AND status = $2',
          [row.id, row.status],
        );
      } catch {
        failed = true;
      }
    }

    // One unavailable object must not prevent other expired files in this batch
    // from being reclaimed. Keep a public-safe failure for lifecycle logging.
    if (failed) throw new Error('Expired private object cleanup failed');
  }
}
