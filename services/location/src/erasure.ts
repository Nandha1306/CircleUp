import type { Pool } from 'pg';
import { queueGroupChange } from '../../../packages/events/producer.js';

/** Erase one member's shares, positions, pins and retry records; safe to run again. */
export async function eraseMember(pool: Pool, userId: string): Promise<void> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');

    // Others are watching a live share, so their circles must be told it is gone.
    const live = await db.query<{ gid: string }>(
      `SELECT DISTINCT gid FROM location_shares
       WHERE uid=$1 AND NOT stopped AND ends>clock_timestamp()`,
      [userId],
    );

    await db.query(
      'DELETE FROM location_points WHERE share IN (SELECT id FROM location_shares WHERE uid=$1)',
      [userId],
    );

    await db.query(
      'DELETE FROM location_arrival_alerts WHERE share_id IN (SELECT id FROM location_shares WHERE uid=$1)',
      [userId],
    );

    await db.query('DELETE FROM location_shares WHERE uid=$1', [userId]);
    await db.query('DELETE FROM location_pins WHERE uid=$1', [userId]);
    await db.query('DELETE FROM location_requests WHERE actor=$1::text', [userId]);

    for (const { gid } of live.rows) await queueGroupChange(db, 'location', gid);

    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
