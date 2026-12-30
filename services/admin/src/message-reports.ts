import type { Pool } from 'pg';

export type MessageAccess = {
  adminId: string;
  messageId: string;
  action: 'preview' | 'remove';
  reason?: string;
};

/** Atomically confirm an open report and audit the permitted access, like photo previews. */
export async function recordMessageAccess(pool: Pool, access: MessageAccess): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO message_actions(actor_id,message_id,action,reason)
     SELECT $1,$2::uuid,$3,$4 WHERE EXISTS (
       SELECT 1 FROM reports WHERE target_type='message' AND target_id=$2::uuid AND status='open')`,
    [access.adminId, access.messageId,
      access.action === 'preview' ? 'message.previewed' : 'message.removal_requested',
      access.action === 'remove' ? access.reason : null],
  );
  return rowCount === 1;
}
