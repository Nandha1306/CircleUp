import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MediaError } from './errors.js';
import { PolicyStore, type PolicyContext } from './policies.js';
import { lockPolicies, transaction } from './transaction.js';
import { uploadBodyLimit } from './objects.js';

export { MediaError } from './errors.js';

/** What the client declares before uploading. */
export interface PhotoInput {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: number;
  caption?: string;
}

/** The upload grant returned to the client. */
export interface Upload {
  photoId: string;
  uploadUrl: string;
  uploadToken: string;
  expiresAt: string;
}

// Reservations allocate private keys; the upload adapter writes the actual bytes.
export class FakeObjectStorage {
  /** Storage path of a photo's original file. */
  key(groupId: string, photoId: string) {
    return `private/groups/${groupId}/photos/${photoId}/original`;
  }
}

/** Reserves group storage quota before any bytes are uploaded. */
export class ReservationStore {
  /** The clock and lifetime can be replaced in tests; grants last 15 minutes by default. */
  constructor(
    readonly pool: Pool,
    private storage = new FakeObjectStorage(),
    private now = () => new Date(),
    private ttlMs = 15 * 60 * 1000,
  ) {}

  /** Expire old reservations in a group and give their quota back. */
  private async expire(client: PoolClient, groupId: string, now: Date) {
    await client.query(
      `
      WITH released AS (
        UPDATE media.photo_reservations SET status = 'expired', storage_cleanup_pending = true
        WHERE group_id = $1 AND status = 'reserved' AND expires_at <= $2
        RETURNING bytes
      )
      UPDATE media.albums SET reserved_bytes = reserved_bytes -
        COALESCE((SELECT SUM(bytes) FROM released), 0)
      WHERE group_id = $1`,
      [groupId, now]
    );
  }

  /** Check policy and quota, then create an upload grant, safe to retry. */
  async reserve(
    userId: string,
    groupId: string,
    key: string,
    input: PhotoInput,
    context: PolicyContext
  ): Promise<Upload> {
    const hash = createHash('sha256')
      .update(
        JSON.stringify([groupId, input.contentType, input.bytes, input.caption ?? null])
      )
      .digest('hex');

    return transaction(this.pool, async (client) => {
      await lockPolicies(client);
      const policy = await new PolicyStore(this.pool).effective(client, context);

      // Recheck on retries as well: disabled Media cannot reissue a grant.
      if (!policy.enabled) {
        throw new MediaError(403, 'MEDIA_DISABLED', 'Media uploads are disabled');
      }

      if (input.bytes > Math.min(policy.imageMaxBytes, uploadBodyLimit)) {
        throw new MediaError(
          413,
          'IMAGE_TOO_LARGE',
          'Declared image size exceeds policy or transport limit'
        );
      }

      // Idempotency is scoped to caller + operation, including across groups.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `reservePhoto:${userId}:${key}`
      ]);

      const previous = await client.query(
        `SELECT * FROM media.photo_reservations
        WHERE uploader_id = $1 AND idempotency_key = $2`,
        [userId, key]
      );

      const now = this.now();

      if (previous.rowCount) {
        const row = previous.rows[0];

        if (row.request_hash !== hash) {
          throw new MediaError(
            409,
            'IDEMPOTENCY_MISMATCH',
            'Key already used for a different request'
          );
        }

        if (row.status !== 'reserved' || row.expires_at <= now) {
          throw new MediaError(
            409,
            'RESERVATION_EXPIRED',
            'Use a new idempotency key for a new reservation'
          );
        }

        return this.upload(row.id, row.group_id, row.upload_token, row.expires_at);
      }

      await client.query(
        'INSERT INTO media.albums (group_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [groupId]
      );

      // Every quota mutation holds this album row lock, including expiry.
      await client.query(
        'SELECT group_id FROM media.albums WHERE group_id = $1 FOR UPDATE',
        [groupId]
      );

      // Lock contention may outlast existing grants. Reclaim against the time
      // we acquired the lock, and give the new grant its full lifetime from here.
      const lockedAt = this.now();

      await this.expire(client, groupId, lockedAt);

      const reserved = await client.query(
        `UPDATE media.albums
        SET reserved_bytes = reserved_bytes + $2
        WHERE group_id = $1 AND used_bytes + reserved_bytes + $2 <= $3
        RETURNING group_id`,
        [groupId, input.bytes, policy.groupStorageMaxBytes]
      );

      if (!reserved.rowCount) {
        throw new MediaError(409, 'QUOTA_EXCEEDED', 'Group storage quota exceeded');
      }

      const id = randomUUID();
      const token = randomBytes(32).toString('base64url');
      const expires = new Date(lockedAt.getTime() + this.ttlMs);

      await client.query(
        `INSERT INTO media.photo_reservations
        (id, group_id, uploader_id, bytes, content_type, caption, object_key,
         upload_token, expires_at, idempotency_key, request_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id,
          groupId,
          userId,
          input.bytes,
          input.contentType,
          input.caption ?? null,
          this.storage.key(groupId, id),
          token,
          expires,
          key,
          hash
        ]
      );

      return this.upload(id, groupId, token, expires);
    });
  }

  /** Build the upload grant response. */
  private upload(id: string, group: string, token: string, expires: Date): Upload {
    return {
      photoId: id,
      uploadUrl: `/v1/groups/${group}/photos/${id}/upload`,
      uploadToken: token,
      expiresAt: expires.toISOString()
    };
  }

  /** Background sweep of every group with expired reservations. */
  async expireReservations(groupId?: string) {
    const groups = await this.pool.query(
      `SELECT DISTINCT group_id FROM media.photo_reservations
      WHERE status = 'reserved' AND expires_at <= $1 AND ($2::uuid IS NULL OR group_id = $2)`,
      [this.now(), groupId ?? null]
    );

    for (const { group_id } of groups.rows) {
      await transaction(this.pool, async (client) => {
        await client.query(
          'SELECT group_id FROM media.albums WHERE group_id = $1 FOR UPDATE',
          [group_id]
        );

        await this.expire(client, group_id, this.now());
      });
    }
  }

  /** Fail if the Media tables have not been migrated. */
  async ready() {
    await this.pool.query('SELECT group_id FROM media.albums LIMIT 0');

    await this.pool.query(
      'SELECT id, storage_cleanup_pending FROM media.photo_reservations LIMIT 0'
    );

    await this.pool.query('SELECT id FROM media.policies LIMIT 0');
    await this.pool.query('SELECT id FROM media.policy_audit LIMIT 0');
    await this.pool.query('SELECT id FROM media.outbox LIMIT 0');
    await this.pool.query('SELECT actor_id FROM media.policy_receipts LIMIT 0');
  }
}
