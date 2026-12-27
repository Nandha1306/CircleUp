import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Child } from './eligibility.js';
import { getPool } from './db.js';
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

    // Only school classes have a teacher who may see a position.
    const { rows } = await getPool().query<{ childId: string; groupId: string; agreed: boolean }>(
      `SELECT m.user_id AS "childId",m.group_id AS "groupId",c.child_id IS NOT NULL AS agreed
       FROM memberships m JOIN groups g ON g.id=m.group_id AND g.is_school
       LEFT JOIN class_location_consents c ON c.group_id=m.group_id AND c.child_id=m.user_id
       WHERE m.user_id=ANY($1::uuid[]) AND m.status='active'`,
      [children.map(child => child.id)],
    );
    const schools = new Map(
      rows.map(row => [row.childId + row.groupId, { teacherMaySeeLocation: row.agreed }]),
    );

    return {
      items: await Promise.all(
        children.map(async child => ({
          ...child,
          // Pick fields one by one, so the parent never receives another member's id.
          groups: (await listGroups(child.id)).items.map(group => ({
            ...schools.get(child.id + group.id),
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

  // A parent says yes (PUT) or takes it back (DELETE); a running share then ends at the next check.
  for (const method of ['PUT', 'DELETE'] as const) {
    app.route<{ Params: { childId: string; groupId: string } }>({
      method,
      url: '/v1/groups/children/:childId/groups/:groupId/location',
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
      handler: async (request, reply) => {
        const parentId = options.userId(request);
        const childId = request.params.childId.toLowerCase();
        const children = await options.children(parentId);
        if (!children.some(child => child.id === childId)) fail(404);

        if (method === 'DELETE') {
          await getPool().query('DELETE FROM class_location_consents WHERE group_id=$1 AND child_id=$2', [
            request.params.groupId,
            childId,
          ]);
        } else {
          const added = await getPool().query(
            `INSERT INTO class_location_consents(group_id,child_id,parent_id)
             SELECT m.group_id,m.user_id,$3 FROM memberships m JOIN groups g ON g.id=m.group_id
             WHERE m.group_id=$1 AND m.user_id=$2 AND m.status='active' AND g.is_school AND NOT g.is_disabled
             ON CONFLICT (group_id,child_id) DO UPDATE SET parent_id=EXCLUDED.parent_id`,
            [request.params.groupId, childId, parentId],
          );
          if (!added.rowCount) fail(404);
        }

        return reply.code(204).send();
      },
    });
  }
}
