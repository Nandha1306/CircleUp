import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { MediaError } from './errors.js';
import { transaction } from './transaction.js';

/** Deletes photos: frees the quota now and leaves file removal to a later cleanup. */
export class DeletionStore {
  /** Uses the shared Media database pool. */
  constructor(private pool: Pool) {}

  /** Fail if the deletion tables have not been migrated. */
  async ready() {
    await this.pool.query('SELECT deleted_at FROM media.photo_reservations LIMIT 0');
    await this.pool.query('SELECT actor_id FROM media.deletion_receipts LIMIT 0');
  }

  /** Remove a reported photo for an admin. The route checks the permission first. */
  async removeByAdmin(
    admin: string,
    photo: string,
    key: string,
    reason: string,
    requestId: string
  ) {
    const { rows } = await this.pool.query(
      'SELECT group_id FROM media.photo_reservations WHERE id=$1',
      [photo]
    );

    if (!rows[0]) throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');

    // An admin may remove any photo, exactly as the circle owner can.
    await this.delete(admin, rows[0].group_id, photo, key, 'owner', requestId, reason);
  }

  /**
   * Mark a photo deleted and queue its event, safe to retry with the same key.
   * An admin's reason also queues the event that Admin turns into an audit entry.
   */
  async delete(
    user: string,
    group: string,
    photo: string,
    key: string,
    role: 'member' | 'owner',
    requestId: string,
    adminReason?: string
  ) {
    await transaction(this.pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `deletePhoto:${user}:${key}`
      ]);

      const receipt = await client.query(
        `SELECT group_id,photo_id FROM media.deletion_receipts
        WHERE actor_id=$1 AND idempotency_key=$2`,
        [user, key]
      );

      if (
        receipt.rowCount &&
        (receipt.rows[0].group_id !== group || receipt.rows[0].photo_id !== photo)
      ) {
        throw new MediaError(
          409,
          'IDEMPOTENCY_MISMATCH',
          'Key already used for a different photo'
        );
      }

      await client.query(
        'SELECT group_id FROM media.albums WHERE group_id=$1 FOR UPDATE',
        [group]
      );

      const found = await client.query(
        `SELECT uploader_id,status,bytes FROM media.photo_reservations
        WHERE group_id=$1 AND id=$2 FOR UPDATE`,
        [group, photo]
      );

      const row = found.rows[0];

      if (!row) throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');

      if (row.uploader_id !== user && role !== 'owner') {
        throw new MediaError(
          403,
          'PHOTO_DELETE_DENIED',
          'Only the uploader or group owner may delete this photo'
        );
      }

      if (receipt.rowCount) return;

      // Give the bytes back to whichever quota counter currently holds them.
      if (row.status !== 'deleted') {
        await client.query(
          'UPDATE media.folders SET cover_photo_id=NULL WHERE group_id=$1 AND cover_photo_id=$2',
          [group, photo]
        );

        if (row.status === 'reserved') {
          await client.query(
            'UPDATE media.albums SET reserved_bytes=reserved_bytes-$2 WHERE group_id=$1',
            [group, row.bytes]
          );
        } else if (row.status === 'submitted' || row.status === 'ready') {
          await client.query(
            'UPDATE media.albums SET used_bytes=used_bytes-$2 WHERE group_id=$1',
            [group, row.bytes]
          );
        }

        await client.query(
          `UPDATE media.photo_reservations SET status='deleted',
          deleted_at=now(),storage_cleanup_pending=true WHERE id=$1`,
          [photo]
        );

        const event = {
          id: randomUUID(),
          type: 'photo.deleted',
          version: 1,
          source: 'media',
          occurredAt: new Date().toISOString(),
          subject: group,
          requestId,
          data: { groupId: group, photoId: photo }
        };

        await client.query('INSERT INTO media.outbox(id,event) VALUES($1,$2)', [
          event.id,
          event
        ]);

        // Same transaction: a removed photo always has its record, even while Admin is down.
        if (adminReason) {
          const removal = {
            ...event,
            id: randomUUID(),
            type: 'photo.removed_by_admin',
            data: { ...event.data, actorId: user, reason: adminReason }
          };

          await client.query('INSERT INTO media.outbox(id,event) VALUES($1,$2)', [
            removal.id,
            removal
          ]);
        }
      }

      await client.query(
        `INSERT INTO media.deletion_receipts(actor_id,idempotency_key,group_id,photo_id)
        VALUES($1,$2,$3,$4)`,
        [user, key, group, photo]
      );
    });
  }
}
