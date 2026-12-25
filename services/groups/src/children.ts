import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Child } from './eligibility.js';
import { bump, fail, lock, transaction } from './joining.js';
import { listGroups } from './repositories/group.repository.js';

/** Routes for the parent dashboard: see each teen's circles and take a teen out of one. */
export function childRoutes(
  app: FastifyInstance,
  options: {
    userId(request: Pick<FastifyRequest, 'headers'>): string;
    children(guardianId: string): Promise<Child[]>;
  },
): void {
  app.get('/v1/groups/children', async request => {
    const children = await options.children(options.userId(request));

    return {
      items: await Promise.all(
        children.map(async child => ({
          ...child,
          // Pick fields one by one, so the parent never receives another member's id.
          groups: (await listGroups(child.id)).items.map(group => ({
            id: group.id,
            name: group.name,
            status: group.status,
            memberCount: group.memberCount,
            role: group.ownerId === child.id ? 'owner' : 'member',
          })),
        })),
      ),
    };
  });

  app.delete<{ Params: { childId: string; groupId: string } }>(
    '/v1/groups/children/:childId/groups/:groupId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['childId', 'groupId'],
          properties: {
            childId: { type: 'string', format: 'uuid' },
            groupId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request, reply) => {
      const childId = request.params.childId.toLowerCase();
      const children = await options.children(options.userId(request));
      if (!children.some(child => child.id === childId)) fail(404);

      await transaction(async db => {
        const group = await lock(db, request.params.groupId);

        const {
          rows: [membership],
        } = await db.query<{ role: string; status: string }>(
          'SELECT role,status FROM memberships WHERE group_id=$1 AND user_id=$2',
          [group.id, childId],
        );

        if (!membership) fail(404);
        // A repeated request finds the work already done.
        if (membership.status !== 'active') return;
        // A circle must always have an owner, so the teen hands it over first.
        if (membership.role === 'owner') fail(409);

        await db.query(
          "UPDATE memberships SET status='removed',updated_at=now() WHERE group_id=$1 AND user_id=$2",
          [group.id, childId],
        );

        await bump(db, group.id, childId, 'removed');
      });

      return reply.code(204).send();
    },
  );
}
