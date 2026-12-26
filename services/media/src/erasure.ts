import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { DeletionStore } from './deletions.js';

/** Delete one member's photos through the normal deletion steps; safe to run again. */
export async function eraseMember(pool: Pool, userId: string): Promise<void> {
  const { rows } = await pool.query<{ id: string; group_id: string }>(
    `SELECT id,group_id FROM media.photo_reservations
     WHERE uploader_id=$1 AND status<>'deleted' ORDER BY id`,
    [userId],
  );

  const deletions = new DeletionStore(pool);

  for (const photo of rows) {
    // The 'member' role only ever allows the uploader's own photo.
    await deletions.delete(
      userId,
      photo.group_id,
      photo.id,
      `erase:${photo.id}`,
      'member',
      randomUUID(),
    );
  }

  // The rows stay for quota and file cleanup, but not the member's own words.
  await pool.query('UPDATE media.photo_reservations SET caption=NULL WHERE uploader_id=$1', [
    userId,
  ]);
}
