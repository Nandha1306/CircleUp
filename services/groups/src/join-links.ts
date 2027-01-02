import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { askParent, isWaiting } from './approvals.js';
import { queueGroupNotice } from './activity-events.js';
import type { Account, JoinDecision } from './eligibility.js';
import {
  addMember,
  bump,
  fail,
  joinPolicy,
  lock,
  requireSeat,
  transaction,
  type JoinPolicy,
  type LockedGroup,
} from './joining.js';

// Keeps a shared link from filling the owner's screen with strangers.
const MAX_PENDING = 100;

type Joiner = { id: string; age?: number };

interface Options {
  actor(request: Pick<FastifyRequest, 'headers'>): Joiner;
  eligible(user: Joiner, policy: JoinPolicy): Promise<JoinDecision>;
  names(userIds: string[]): Promise<Account[]>;
}

const id = { type: 'string', format: 'uuid' };

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The token travels in a header, so it never appears in an address or a log. */
function tokenFrom(request: FastifyRequest): string {
  const token = request.headers['invite-token'];
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail(400);

  return token;
}

/** Lock the circle and refuse anyone but its current owner. */
async function lockOwned(
  db: PoolClient,
  groupId: string,
  userId: string,
): Promise<LockedGroup> {
  const group = await lock(db, groupId);

  const {
    rows: [member],
  } = await db.query(
    "SELECT role FROM memberships WHERE group_id=$1 AND user_id=$2 AND status='active'",
    [groupId, userId],
  );

  if (!member) fail(404);
  if (member.role !== 'owner') fail(403);

  return group;
}

/** Lock the circle behind a working link. School classes join by email invitation only. */
async function lockLink(db: PoolClient, token: string) {
  const {
    rows: [found],
  } = await db.query('SELECT group_id FROM group_join_links WHERE token_hash=$1', [hash(token)]);

  if (!found) fail(404);

  const group = await lock(db, found.group_id);

  const {
    rows: [link],
  } = await db.query<{ id: string; needs_approval: boolean; expires_at: Date }>(
    `SELECT id,needs_approval,expires_at FROM group_join_links
     WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`,
    [hash(token)],
  );

  const {
    rows: [{ is_school: school }],
  } = await db.query('SELECT is_school FROM groups WHERE id=$1', [group.id]);

  if (!link || school) fail(404);

  return { group, link };
}

/** Saved membership status: a removed person may not come back through a shared link. */
async function membershipStatus(db: PoolClient, groupId: string, userId: string) {
  const {
    rows: [row],
  } = await db.query<{ status: string }>(
    'SELECT status FROM memberships WHERE group_id=$1 AND user_id=$2',
    [groupId, userId],
  );

  return row?.status;
}

/** The age and seat rules of every other way of joining. */
async function checkJoin(
  db: PoolClient,
  group: LockedGroup,
  user: Joiner,
  options: Options,
) {
  if ((await membershipStatus(db, group.id, user.id)) === 'removed') fail(403);

  const policy = await joinPolicy(db, group);
  const decision = await options.eligible(user, policy);

  if (!decision.eligible) fail(403);

  await requireSeat(db, group.id, user.id, policy);

  return decision;
}

/** Join now, or wait for a parent when the person is a teen. */
async function admit(
  db: PoolClient,
  groupId: string,
  userId: string,
  needsParent: boolean,
) {
  if (!needsParent) return addMember(db, groupId, userId);
  if (!(await isWaiting(db, groupId, userId))) await askParent(db, groupId, userId);
}

/** Owner routes to manage the link, and the routes a person with the link uses. */
export function joinLinkRoutes(app: FastifyInstance, options: Options): void {
  const owner = { params: { type: 'object', required: ['groupId'], properties: { groupId: id } } };
  type Owned = { Params: { groupId: string } };

  app.post<Owned & { Body: { needsApproval?: boolean } | null }>(
    '/v1/groups/:groupId/join-link',
    {
      schema: {
        ...owner,
        body: {
          type: ['object', 'null'],
          additionalProperties: false,
          properties: { needsApproval: { type: 'boolean' } },
        },
      },
    },
    async (request, reply) => {
      const user = options.actor(request);
      const { groupId } = request.params;
      const token = randomBytes(32).toString('hex');

      const link = await transaction(async db => {
        await lockOwned(db, groupId, user.id);
        const {
          rows: [group],
        } = await db.query('SELECT is_school FROM groups WHERE id=$1', [groupId]);

        if (group.is_school) fail(409);

        // Resetting stops the old link at once.
        await db.query(
          'UPDATE group_join_links SET revoked_at=now() WHERE group_id=$1 AND revoked_at IS NULL',
          [groupId],
        );

        const {
          rows: [row],
        } = await db.query(
          `INSERT INTO group_join_links(group_id,token_hash,created_by,needs_approval)
           VALUES($1,$2,$3,$4)
           RETURNING needs_approval AS "needsApproval",expires_at AS "expiresAt"`,
          [groupId, hash(token), user.id, request.body?.needsApproval ?? true],
        );

        return row;
      });

      // Shown once: only the hash is kept.
      return reply
        .header('Cache-Control', 'no-store')
        .code(201)
        .send({ ...link, link: '/join#g_' + token });
    },
  );

  app.get<Owned>('/v1/groups/:groupId/join-link', { schema: owner }, async request => {
    const user = options.actor(request);
    const { groupId } = request.params;

    return transaction(async db => {
      await lockOwned(db, groupId, user.id);

      const {
        rows: [row],
      } = await db.query(
        `SELECT needs_approval AS "needsApproval",use_count AS "useCount",expires_at AS "expiresAt"
         FROM group_join_links WHERE group_id=$1 AND revoked_at IS NULL AND expires_at>now()`,
        [groupId],
      );

      return { link: row ?? null };
    });
  });

  app.delete<Owned>('/v1/groups/:groupId/join-link', { schema: owner }, async (request, reply) => {
    const user = options.actor(request);
    const { groupId } = request.params;

    await transaction(async db => {
      await lockOwned(db, groupId, user.id);
      await db.query(
        'UPDATE group_join_links SET revoked_at=now() WHERE group_id=$1 AND revoked_at IS NULL',
        [groupId],
      );
    });

    return reply.code(204).send();
  });

  app.post('/v1/groups/join-link/preview', async request => {
    const token = tokenFrom(request);

    return transaction(async db => {
      const { group, link } = await lockLink(db, token);

      return { groupName: group.name, needsApproval: link.needs_approval, expiresAt: link.expires_at };
    });
  });

  app.post('/v1/groups/join-link/join', async (request, reply) => {
    const user = options.actor(request);
    const token = tokenFrom(request);

    const result = await transaction(async db => {
      const { group, link } = await lockLink(db, token);
      if ((await membershipStatus(db, group.id, user.id)) === 'active') {
        return { status: 'joined', groupId: group.id };
      }

      const { needsParent } = await checkJoin(db, group, user, options);
      let added = true;

      if (link.needs_approval) {
        const {
          rows: [waiting],
        } = await db.query<{ count: number; mine: boolean }>(
          `SELECT count(*)::int AS count,COALESCE(bool_or(user_id=$2),false) AS mine
           FROM group_join_requests WHERE group_id=$1 AND status='pending'`,
          [group.id, user.id],
        );

        if (waiting.mine) return { status: 'waiting_for_owner', groupId: group.id };
        if (waiting.count >= MAX_PENDING) fail(409);

        const {
          rows: [owner],
        } = await db.query<{ user_id: string }>(
          `SELECT user_id FROM memberships
           WHERE group_id=$1 AND role='owner' AND status='active'`,
          [group.id],
        );
        if (!owner) fail(404);

        const {
          rows: [joinRequest],
        } = await db.query<{ id: string }>(
          `INSERT INTO group_join_requests(group_id,user_id,link_id)
           VALUES($1,$2,$3) RETURNING id`,
          [group.id, user.id, link.id],
        );

        await queueGroupNotice(db, {
          type: 'join.requested',
          groupId: group.id,
          userId: user.id,
          ownerId: owner.user_id,
          joinRequestId: joinRequest.id,
        });
      } else {
        added = !(await isWaiting(db, group.id, user.id));
        await admit(db, group.id, user.id, needsParent);
      }

      if (added) {
        await db.query('UPDATE group_join_links SET use_count=use_count+1 WHERE id=$1', [link.id]);
      }

      if (link.needs_approval) return { status: 'waiting_for_owner', groupId: group.id };

      return { status: needsParent ? 'waiting_for_parent' : 'joined', groupId: group.id };
    });

    // The web client selects the joined circle after refreshing its membership list.
    return reply.code(result.status === 'joined' ? 200 : 202).send(result);
  });

  app.get<Owned>('/v1/groups/:groupId/join-requests', { schema: owner }, async request => {
    const user = options.actor(request);
    const { groupId } = request.params;

    const rows = await transaction(async db => {
      await lockOwned(db, groupId, user.id);

      const found = await db.query<{ id: string; userId: string; createdAt: Date }>(
        `SELECT id,user_id AS "userId",created_at AS "createdAt" FROM group_join_requests
         WHERE group_id=$1 AND status='pending' ORDER BY created_at,id LIMIT ${MAX_PENDING}`,
        [groupId],
      );

      return found.rows;
    });

    // Looked up after the transaction, so a slow Identity never holds the circle's lock.
    const found = rows.length ? await options.names(rows.map(row => row.userId)).catch(() => []) : [];
    const names = new Map(found.map(account => [account.id, account.displayName]));

    return { items: rows.map(row => ({ ...row, displayName: names.get(row.userId) ?? row.userId })) };
  });

  app.post<{ Params: { groupId: string; requestId: string }; Body: { decision: 'approve' | 'reject' } }>(
    '/v1/groups/:groupId/join-requests/:requestId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['groupId', 'requestId'],
          properties: { groupId: id, requestId: id },
        },
        body: {
          type: 'object',
          required: ['decision'],
          additionalProperties: false,
          properties: { decision: { type: 'string', enum: ['approve', 'reject'] } },
        },
      },
    },
    async (request, reply) => {
      const user = options.actor(request);
      const { groupId, requestId } = request.params;
      const wanted = request.body.decision === 'approve' ? 'approved' : 'rejected';

      await transaction(async db => {
        const group = await lockOwned(db, groupId, user.id);

        const {
          rows: [found],
        } = await db.query<{ user_id: string; status: string }>(
          'SELECT user_id,status FROM group_join_requests WHERE id=$1 AND group_id=$2 FOR UPDATE',
          [requestId, groupId],
        );

        if (!found) fail(404);
        if (found.status === wanted) return;
        if (found.status !== 'pending') fail(409);

        const already = (await membershipStatus(db, groupId, found.user_id)) === 'active';

        if (wanted === 'approved' && !already) {
          // Time has passed, so age, seats and membership are checked again.
          const { needsParent } = await checkJoin(db, group, { id: found.user_id }, options);
          await admit(db, groupId, found.user_id, needsParent);
        }

        await db.query(
          'UPDATE group_join_requests SET status=$2,decided_by=$3,decided_at=now() WHERE id=$1',
          [requestId, wanted, user.id],
        );
      });

      return reply.code(204).send();
    },
  );

  app.patch<Owned & { Body: { name: string } }>(
    '/v1/groups/:groupId',
    {
      schema: {
        ...owner,
        body: {
          type: 'object',
          required: ['name'],
          additionalProperties: false,
          properties: { name: { type: 'string', minLength: 1, maxLength: 100 } },
        },
      },
    },
    async (request, reply) => {
      const user = options.actor(request);
      const { groupId } = request.params;
      const name = request.body.name.trim();
      if (!name) fail(400);

      await transaction(async db => {
        await lockOwned(db, groupId, user.id);
        await db.query('UPDATE groups SET name=$2 WHERE id=$1', [groupId, name]);
        // No "renamed" action exists; this one only tells open screens to reload.
        await bump(db, groupId, user.id, 'organization_changed');
      });

      return reply.code(204).send();
    },
  );

  app.delete<Owned>('/v1/groups/:groupId', { schema: owner }, async (request, reply) => {
    const user = options.actor(request);
    const { groupId } = request.params;

    await transaction(async db => {
      await lockOwned(db, groupId, user.id);
      await db.query(
        'UPDATE groups SET is_disabled=true,closed_at=now(),closed_by=$2,updated_at=now() WHERE id=$1',
        [groupId, user.id],
      );
      await bump(db, groupId, user.id, 'organization_changed');
    });

    return reply.code(204).send();
  });
}
