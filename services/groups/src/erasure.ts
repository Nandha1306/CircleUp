import type { Pool, PoolClient } from 'pg';
import { bump } from './joining.js';

/** Hand over ordinary circles, but close a school class when its owner is erased. */
async function leaveCircle(db: PoolClient, groupId: string, userId: string): Promise<void> {
  // Not joining.lock: a disabled circle must still give up its rows.
  const {
    rows: [group],
  } = await db.query<{ is_disabled: boolean; is_school: boolean }>(
    'SELECT is_disabled,is_school FROM groups WHERE id=$1 FOR UPDATE',
    [groupId],
  );

  const {
    rows: [membership],
  } = await db.query<{ role: string; status: string }>(
    'SELECT role,status FROM memberships WHERE group_id=$1 AND user_id=$2',
    [groupId, userId],
  );

  if (membership?.status !== 'active') return;

  if (membership.role === 'owner' && !group.is_disabled) {
    const {
      rows: [successor],
    } = await db.query<{ user_id: string }>(
      // School members must never inherit the location authority of a teacher.
      `SELECT user_id FROM memberships WHERE group_id=$1 AND user_id<>$2 AND status='active'
       AND NOT $3::boolean
       ORDER BY joined_at,user_id LIMIT 1`,
      [groupId, userId, group.is_school],
    );

    // Only one active owner is allowed, so step down before the successor steps up.
    await db.query("UPDATE memberships SET role='member' WHERE group_id=$1 AND user_id=$2", [
      groupId,
      userId,
    ]);

    if (successor) {
      await db.query(
        "UPDATE memberships SET role='owner',updated_at=now() WHERE group_id=$1 AND user_id=$2",
        [groupId, successor.user_id],
      );
    } else {
      await db.query('UPDATE groups SET is_disabled=true,updated_at=now() WHERE id=$1', [groupId]);
    }
  }

  await db.query(
    "UPDATE memberships SET status='left',updated_at=now() WHERE group_id=$1 AND user_id=$2",
    [groupId, userId],
  );

  // Live updates and other services learn of the departure from this event.
  await bump(db, groupId, userId, 'left');
}

/** Erase what Groups stores about one member; safe to run again. */
export async function eraseMember(pool: Pool, userId: string, email?: string): Promise<void> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');

    // A fixed order stops two erasures from locking the same circles the opposite way round.
    const { rows } = await db.query<{ group_id: string }>(
      `SELECT group_id FROM memberships WHERE user_id=$1
       UNION SELECT group_id FROM group_join_approvals WHERE user_id=$1
       UNION SELECT group_id FROM group_join_requests WHERE user_id=$1
       UNION SELECT group_id FROM group_messages WHERE sender_id=$1
       ORDER BY group_id`,
      [userId],
    );

    for (const { group_id: groupId } of rows) await leaveCircle(db, groupId, userId);

    await db.query('DELETE FROM memberships WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM group_join_approvals WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM group_join_requests WHERE user_id=$1', [userId]);

    await db.query('DELETE FROM group_messages WHERE sender_id=$1', [userId]);
    await db.query('DELETE FROM chat_reads WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM chat_typing WHERE user_id=$1', [userId]);

    await db.query('DELETE FROM member_blocks WHERE blocker_id=$1 OR blocked_id=$1', [userId]);

    await db.query('DELETE FROM class_location_consents WHERE child_id=$1 OR parent_id=$1', [userId]);

    if (email) {
      await db.query("DELETE FROM group_invites WHERE channel='email' AND recipient=$1", [
        email.toLowerCase(),
      ]);
    }

    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
