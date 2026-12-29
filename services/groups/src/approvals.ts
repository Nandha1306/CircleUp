import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { getPool } from './db.js';
import type { Child, JoinDecision } from './eligibility.js';
import {
  addMember,
  fail,
  joinPolicy,
  lock,
  requireSeat,
  transaction,
  type JoinPolicy,
} from './joining.js';
import { queueGroupNotice } from './activity-events.js';

/** Ask the parent instead of joining. An old unanswered request makes room for the new one. */
export async function askParent(db: PoolClient, groupId: string, userId: string): Promise<void> {
  await db.query(
    `UPDATE group_join_approvals SET status='expired'
     WHERE group_id=$1 AND user_id=$2 AND status='pending' AND expires_at<=clock_timestamp()`,
    [groupId, userId],
  );

  const added = await db.query<{ id: string }>(
    `INSERT INTO group_join_approvals(group_id,user_id)
     VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id`,
    [groupId, userId],
  );

  if (!added.rowCount) fail(409);

  await queueGroupNotice(db, {
    type: 'parent.requested',
    groupId,
    userId,
    approvalId: added.rows[0].id,
  });
}

/** Tell a repeated accept whether the answer is still with the parent. */
export async function isWaiting(db: PoolClient, groupId: string, userId: string): Promise<boolean> {
  const open = await db.query(
    `SELECT 1 FROM group_join_approvals
     WHERE group_id=$1 AND user_id=$2 AND status='pending' AND expires_at>clock_timestamp()`,
    [groupId, userId],
  );

  return Boolean(open.rowCount);
}

/** Routes where a parent sees and answers the join requests of their own children. */
export function approvalRoutes(
  app: FastifyInstance,
  options: {
    userId(request: Pick<FastifyRequest, 'headers'>): string;
    children(guardianId: string): Promise<Child[]>;
    eligible(user: { id: string; age?: number }, policy: JoinPolicy): Promise<JoinDecision>;
  },
): void {
  app.get('/v1/groups/join-approvals', async request => {
    const userId = options.userId(request);
    const children = await options.children(userId);

    const { rows } = await getPool().query<{
      id: string;
      userId: string;
      status: string;
      groupName: string;
      memberCount: number;
      createdAt: Date;
      expiresAt: Date;
    }>(
      `SELECT a.id,a.user_id AS "userId",a.status,g.name AS "groupName",
              a.created_at AS "createdAt",a.expires_at AS "expiresAt",
              (SELECT count(*)::int FROM memberships m WHERE m.group_id=g.id AND m.status='active') AS "memberCount"
       FROM group_join_approvals a JOIN groups g ON g.id=a.group_id
       WHERE NOT g.is_disabled AND a.expires_at>now()
         AND ((a.user_id=ANY($1::uuid[]) AND a.status='pending')
           OR (a.user_id=$2 AND a.status IN ('pending','declined')
             -- An old "declined" would confuse a teen who has asked again since.
             AND NOT EXISTS (SELECT 1 FROM group_join_approvals newer
               WHERE newer.group_id=a.group_id AND newer.user_id=a.user_id AND newer.created_at>a.created_at)))
       ORDER BY a.created_at DESC,a.id LIMIT 100`,
      [children.map(child => child.id), userId],
    );

    // Fields shown to both the parent and the teen.
    const shared = (row: typeof rows[number]) => ({
      id: row.id,
      groupName: row.groupName,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    });

    return {
      items: rows
        .filter(row => row.userId !== userId)
        .map(row => ({
          ...shared(row),
          memberCount: row.memberCount,
          child: children.find(child => child.id === row.userId)!,
        })),
      mine: rows
        .filter(row => row.userId === userId)
        .map(row => ({ ...shared(row), status: row.status })),
    };
  });

  app.post<{ Params: { approvalId: string }; Body: { decision: 'accept' | 'decline' } }>(
    '/v1/groups/join-approvals/:approvalId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['approvalId'],
          properties: { approvalId: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          required: ['decision'],
          additionalProperties: false,
          properties: { decision: { type: 'string', enum: ['accept', 'decline'] } },
        },
      },
    },
    async (request, reply) => {
      const parentId = options.userId(request);
      const { approvalId } = request.params;
      const wanted = request.body.decision === 'accept' ? 'approved' : 'declined';
      const children = await options.children(parentId);

      await transaction(async db => {
        const {
          rows: [found],
        } = await db.query<{ group_id: string; user_id: string }>(
          'SELECT group_id,user_id FROM group_join_approvals WHERE id=$1',
          [approvalId],
        );

        // Strangers get the same answer as for an unknown id.
        if (!found || !children.some(child => child.id === found.user_id)) fail(404);

        const group = await lock(db, found.group_id);

        const {
          rows: [approval],
        } = await db.query<{ status: string; open: boolean }>(
          'SELECT status,expires_at>clock_timestamp() AS open FROM group_join_approvals WHERE id=$1 FOR UPDATE',
          [approvalId],
        );

        // The other parent or a repeated tap may have answered first.
        if (approval.status === wanted) return;
        if (approval.status !== 'pending' || !approval.open) fail(409);

        if (wanted === 'approved') {
          // Days may have passed since the invitation, so check age and seats again.
          const policy = await joinPolicy(db, group);
          if (!(await options.eligible({ id: found.user_id }, policy)).eligible) fail(403);
          await requireSeat(db, group.id, found.user_id, policy);
          await addMember(db, group.id, found.user_id);
        }

        await db.query(
          'UPDATE group_join_approvals SET status=$2,decided_by=$3,decided_at=now() WHERE id=$1',
          [approvalId, wanted, parentId],
        );
      });

      return reply.code(204).send();
    },
  );
}
