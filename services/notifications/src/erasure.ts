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
