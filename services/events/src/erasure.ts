import type { Pool } from 'pg';

/** Erase one member's event replies and poll votes; their events and polls stay. */
export async function eraseMember(pool: Pool, userId: string): Promise<void> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');

    await db.query('DELETE FROM event_rsvps WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM group_poll_votes WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM group_poll_receipts WHERE user_id=$1', [userId]);

    // The cancelled event stays for the circle; only the link to this person goes.
    await db.query('DELETE FROM event_change_idempotency WHERE caller_id=$1', [userId]);
    await db.query('UPDATE events SET cancelled_by=NULL WHERE cancelled_by=$1', [userId]);

    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
