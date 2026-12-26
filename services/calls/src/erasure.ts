import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { endIfEmpty, endInTransaction, transaction, type CallRow } from './calls.js';

/** Take one member out of live calls and erase their call records; safe to run again. */
export async function eraseMember(pool: Pool, userId: string): Promise<void> {
  await transaction(pool, async db => {
    const requestId = randomUUID();

    // Every live call this person is part of, locked in a fixed order.
    const { rows } = await db.query<CallRow>(
      `SELECT * FROM calls c WHERE status<>'ended' AND (
         (callee_id IS NOT NULL AND (started_by=$1 OR callee_id=$1))
         OR (callee_id IS NULL AND EXISTS (
           SELECT 1 FROM call_participants p WHERE p.call_id=c.id AND p.user_id=$1 AND p.left_at IS NULL))
       ) ORDER BY id FOR UPDATE`,
      [userId],
    );

    for (const call of rows) {
      if (call.callee_id) {
        await endInTransaction(db, call, 'ended_by_user', requestId);
        continue;
      }

      await db.query(
        'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL',
        [call.id, userId],
      );

      // Checked while their row still exists, or a call they were alone in would look never joined.
      await endIfEmpty(db, call, requestId);
    }

    await db.query('DELETE FROM call_participants WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM call_declines WHERE user_id=$1', [userId]);
    await db.query('DELETE FROM call_receipts WHERE actor=$1', [userId]);
  });
}
