import type { FastifyReply } from 'fastify';
import type { Pool, PoolClient } from 'pg';

/** Resolve the active chat switch using the same scope order as group joins. */
export async function chatIsEnabled(db: Pool | PoolClient, groupId: string): Promise<boolean> {
  const { rows } = await db.query<{ chat_enabled: boolean }>(
    `SELECT (p.settings->>'chatEnabled')::boolean AS chat_enabled
     FROM groups g CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p
     WHERE g.id=$1`,
    [groupId],
  );

  return rows[0]?.chat_enabled === true;
}

/** Send a stable, machine-readable refusal that clients can distinguish from delete permission. */
export function chatDisabled(reply: FastifyReply, requestId: string) {
  return reply.code(403).type('application/problem+json').send({
    type: 'urn:circleup:error:chat-disabled',
    title: 'Chat is disabled by policy',
    status: 403,
    code: 'CHAT_DISABLED',
    requestId,
  });
}
