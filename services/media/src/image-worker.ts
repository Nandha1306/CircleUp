import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { contentHash, type PrivateObjects } from './objects.js';
import { processImage, UnsafeImage } from './image-processing.js';
import { transaction } from './transaction.js';

export interface PhotoJob {
  id: string;
  requestId: string;
  data: { groupId: string; photoId: string };
}

/** Checks uploaded images and creates their safe copies. */
export class ImageWorker {
  constructor(
    private pool: Pool,
    private objects: PrivateObjects,
  ) {}

  /** Check that the database tables and private storage are available. */
  async ready() {
    await this.pool.query('SELECT message_id FROM media.worker_failures LIMIT 0');
    await this.pool.query('SELECT event_id FROM media.worker_receipts LIMIT 0');

    await this.pool.query(
      'SELECT approved_key, rejection_code FROM media.photo_reservations LIMIT 0',
    );

    await this.objects.ready();
  }

  /** Approve or reject one submitted photo exactly once. */
  async process(job: PhotoJob) {
    await transaction(this.pool, async client => {
      // Match upload/expiry lock order. Two events for one photo, or two workers
      // handling a replay, cannot account quota or publish outcomes twice.
      await client.query('SELECT group_id FROM media.albums WHERE group_id=$1 FOR UPDATE', [
        job.data.groupId,
      ]);

      const found = await client.query(
        'SELECT * FROM media.photo_reservations WHERE id=$1 AND group_id=$2 FOR UPDATE',
        [job.data.photoId, job.data.groupId],
      );

      if (
        (await client.query('SELECT 1 FROM media.worker_receipts WHERE event_id=$1', [job.id]))
          .rowCount
      )
        return;
      if (!found.rowCount) throw new Error('Submitted photo unavailable');
      const row = found.rows[0];
      if (row.status === 'submitted') {
        const bytes = await this.objects.read(row.object_key);
        // Missing storage can be temporary; leave the message pending for retry.
        if (!bytes) throw new Error('Original unavailable');
        let rejection: string | undefined;
        let processed: Awaited<ReturnType<typeof processImage>> | undefined;

        try {
          if (
            bytes.length !== Number(row.uploaded_bytes) ||
            contentHash(bytes) !== row.content_hash
          )
            throw new UnsafeImage('IMAGE_INTEGRITY');
          processed = await processImage(bytes, row.content_type);
        } catch (error) {
          if (!(error instanceof UnsafeImage)) throw error;
          rejection = error.code;
        }

        const base = row.object_key.slice(0, -'original'.length);

        if (processed) {
          // Deterministic private keys and immutable writes tolerate a DB rollback
          // after object writes. No approved key is visible until this commit.
          await this.objects.put(base + 'approved', processed.approved);
          await this.objects.put(base + 'thumbnail', processed.thumbnail);

          await client.query(
            `UPDATE media.photo_reservations SET status='ready', approved_key=$2,
            thumbnail_key=$3,width=$4,height=$5,processed_at=now() WHERE id=$1`,
            [row.id, base + 'approved', base + 'thumbnail', processed.width, processed.height],
          );
        } else {
          await client.query(
            "UPDATE media.photo_reservations SET status='rejected',rejection_code=$2,processed_at=now(),storage_cleanup_pending=true WHERE id=$1",
            [row.id, rejection],
          );

          await client.query('UPDATE media.albums SET used_bytes=used_bytes-$2 WHERE group_id=$1', [
            row.group_id,
            row.bytes,
          ]);
        }

        const event = {
          id: randomUUID(),
          type: processed ? 'photo.ready' : 'photo.rejected',
          version: 1,
          source: 'media',
          occurredAt: new Date().toISOString(),
          subject: row.group_id,
          requestId: job.requestId,
          data: {
            groupId: row.group_id,
            photoId: row.id,
            // Only a ready photo is announced, and never to the person who uploaded it.
            ...(processed ? { actorId: row.uploader_id } : {}),
          },
        };

        await client.query('INSERT INTO media.outbox(id,event) VALUES($1,$2)', [event.id, event]);
      } else if (!['ready', 'rejected', 'deleted'].includes(row.status))
        throw new Error('Photo is not submitted');

      await client.query('INSERT INTO media.worker_receipts(event_id,photo_id) VALUES($1,$2)', [
        job.id,
        job.data.photoId,
      ]);
    });
  }
}
