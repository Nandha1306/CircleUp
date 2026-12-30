import type { Pool } from 'pg';

/** Erase one member's notifications, preferences, devices and delivery jobs; safe to run again. */
export async function eraseMember(pool: Pool, userId: string): Promise<void> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');

    await db.query('DELETE FROM notifications WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM notification_preferences WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM notification_devices WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM notification_delivery WHERE member_id=$1', [userId]);
    // An anonymous ended tombstone prevents replay during cross-service erasure.
    await db.query(`UPDATE call_push_events SET ended=true,
      caller_id=CASE WHEN caller_id=$1 THEN NULL ELSE caller_id END,
      callee_id=CASE WHEN callee_id=$1 THEN NULL ELSE callee_id END
      WHERE caller_id=$1 OR callee_id=$1`, [userId]);
    await db.query(
      'DELETE FROM notification_parent_locks WHERE child_id=$1 OR guardian_id=$1',
      [userId],
    );

    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
