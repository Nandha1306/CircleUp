import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getPool } from './db.js';
import { fail } from './joining.js';

/** Routes for a member's own block list; nobody can see who blocked them. */
export function blockRoutes(
  app: FastifyInstance,
  options: { userId(request: Pick<FastifyRequest, 'headers'>): string },
): void {
  app.get('/v1/groups/blocks', async request => {
    const { rows } = await getPool().query<{ userId: string }>(
      'SELECT blocked_id AS "userId" FROM member_blocks WHERE blocker_id=$1 ORDER BY created_at,blocked_id',
      [options.userId(request)],
    );

    return { items: rows };
  });

  const schema = {
    params: {
      type: 'object',
      required: ['userId'],
      properties: { userId: { type: 'string', format: 'uuid' } },
    },
  };

  app.put<{ Params: { userId: string } }>('/v1/groups/blocks/:userId', { schema }, async (request, reply) => {
    const userId = options.userId(request);
    const other = request.params.userId.toLowerCase();

    if (other === userId.toLowerCase()) fail(400);

    // Only people who met in a circle can be blocked, so ids cannot be guessed and collected.
    const { rowCount } = await getPool().query(
      `INSERT INTO member_blocks(blocker_id,blocked_id)
       SELECT $1,$2 WHERE EXISTS (
         SELECT 1 FROM memberships mine JOIN memberships theirs ON theirs.group_id=mine.group_id
         WHERE mine.user_id=$1 AND theirs.user_id=$2
       ) ON CONFLICT (blocker_id,blocked_id) DO UPDATE SET created_at=member_blocks.created_at`,
      [userId, other],
    );

    if (!rowCount) fail(404);

    return reply.code(204).send();
  });

  app.delete<{ Params: { userId: string } }>('/v1/groups/blocks/:userId', { schema }, async (request, reply) => {
    await getPool().query('DELETE FROM member_blocks WHERE blocker_id=$1 AND blocked_id=$2', [
      options.userId(request),
      request.params.userId,
    ]);

    return reply.code(204).send();
  });
}
