import { joinChecker } from './eligibility.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPool, policy } from './db.js';
import { getGroupById } from './repositories/group.repository.js';
import { memberFor, memberMode, adminFor, requirePolicyAdmin } from '../../../packages/member-auth/requests.js';
import { queueGroupChange } from '../../../packages/events/producer.js';

// Registered only for loopback development. Contacts come from fixtures, never the invite response.
export function actor(r: FastifyRequest) {
  if (memberMode()) {
    const admin = adminFor(r);
    if (admin) return { id: admin.userId, email: '', phone: undefined, age: undefined, admin: true };
    const member = memberFor(r);
    if (!member?.email) return;
    return { id: member.userId, email: member.email, phone: undefined, age: undefined, admin: false };
  }
  const n = /^Bearer local-([1-4])$/.exec(r.headers.authorization ?? '')?.[1];
  if (!n) return;
  return {
    id:
      n.repeat(8) +
      '-' +
      n.repeat(4) +
      '-4' +
      n.repeat(3) +
      '-8' +
      n.repeat(3) +
      '-' +
      n.repeat(12),
    email: 'user' + n + '@example.test',
    phone: '+1202555010' + n,
    age: n === '4' ? 17 : 25,
    admin: n === '1',
  };
}
function fail(statusCode: number): never {
  throw Object.assign(new Error('Group action denied'), { statusCode });
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
async function transaction<T>(fn: (db: PoolClient) => Promise<T>) {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    db.release();
  }
}
// Serialize joins, transfers and removals on the same group before counting seats.
async function lock(db: PoolClient, id: string) {
  const {
    rows: [g],
  } = await db.query('SELECT * FROM groups WHERE id=$1 FOR UPDATE', [id]);
  if (!g || g.is_disabled) fail(404);
  return g;
}
/** Advance membership version and persist its invalidation before the caller commits. */
async function bump(db: PoolClient, id: string, userId: string, action: 'joined' | 'removed' | 'left' | 'transferred') {
  const result = await db.query(
    'UPDATE groups SET membership_revision=membership_revision+1,updated_at=now() WHERE id=$1 RETURNING membership_revision',
    [id],
  );
  await queueGroupChange(db, 'groups', id, { userId, action, revision: Number(result.rows[0].membership_revision) });
}
const base = '/v1/groups/:groupId';
const admin = '/v1/admin/policies/groups';
function uuid(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/i.test(value) ||
    /[^a-f0-9-]/i.test(value)
  )
    fail(400);
  return value.toLowerCase();
}
// Reject unsupported scopes so a regional write cannot overwrite global defaults.
function policyView(row: Record<string, unknown>) {
  return {
    scope: { type: 'global' },
    version: 'v' + row.revision,
    values: {
      groupMin: row.min_size,
      groupMax: row.max_size,
      joinAgeMin: row.min_age,
      joinAgeMax: row.max_age,
    },
  };
}
export function registerActions(app: FastifyInstance) {
  const eligible = joinChecker(app);
  app.get(admin, async (r) => {
    if (!actor(r)?.admin) fail(403);
    if (memberMode()) requirePolicyAdmin(r, 'groups', { type: 'global' });
    const q = r.query as Record<string, string>;
    if (q.scopeType !== 'global' || q.scopeId !== undefined) fail(400);
    return policyView(await policy());
  });
  app.put(admin, async (r) => {
    const user = actor(r);
    if (!user?.admin) fail(403);
    if (memberMode()) requirePolicyAdmin(r, 'groups', { type: 'global' });
    const input = r.body as {
      scope?: { type: string };
      values?: Record<string, number>;
      expectedVersion?: string;
      reason?: string;
    };
    if (
      input?.scope?.type !== 'global' ||
      Object.keys(input.scope).length !== 1 ||
      !input.values ||
      Object.keys(input.values).length !== 4 ||
      Object.keys(input).length !== 4 ||
      typeof input.expectedVersion !== 'string' ||
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.length > 400
    )
      fail(400);
    const {
      groupMin: min_size,
      groupMax: max_size,
      joinAgeMin: min_age,
      joinAgeMax: max_age,
    } = input.values;
    const values = [min_size, max_size, min_age, max_age];
    if (
      !values.every(Number.isSafeInteger) ||
      min_size < 1 ||
      max_size < min_size ||
      max_size > 2147483647 ||
      min_age < 18 ||
      max_age < min_age ||
      max_age > 120
    )
      fail(400);
    // Compare and increment in one statement to prevent stale admin writes.
    return transaction(async (db) => {
      const {
        rows: [row],
      } = await db.query(
        "UPDATE group_policy SET min_size=$1,max_size=$2,min_age=$3,max_age=$4,revision=revision+1 WHERE 'v'||revision::text=$5 RETURNING *",
        [...values, input.expectedVersion],
      );
      if (!row) fail(409);
      await db.query(
        'INSERT INTO group_policy_history(revision,actor_id,reason,policy_values) VALUES($1,$2,$3,$4)',
        [row.revision, user.id, input.reason, input.values],
      );
      return policyView(row);
    });
  });
  app.get(base + '/members', async (r) => {
    const id = uuid((r.params as Record<string, string>).groupId);
    const { rows } = await getPool().query(
      `SELECT m.user_id AS "userId", m.role, m.user_id::text AS "displayName" FROM memberships m JOIN groups g ON g.id=m.group_id WHERE NOT g.is_disabled AND m.group_id=$1 AND m.status='active' AND EXISTS(SELECT 1 FROM memberships WHERE group_id=$1 AND user_id=$2 AND status='active')`,
      [id, actor(r)!.id],
    );
    if (!rows.length) fail(404);
    return { items: rows };
  });
  for (const [method, path] of [
    ['POST', 'invites'],
    ['DELETE', 'members/:userId'],
    ['PUT', 'owner'],
    ['DELETE', 'membership'],
  ] as const) {
    app.route({
      method,
      url: base + '/' + path,
      handler: async (r, reply) => {
        const params = r.params as Record<string, string>;
        const id = uuid(params.groupId),
          user = actor(r)!.id;
        const body = (r.body ?? {}) as Record<string, string>;
        const invite = await transaction(async (db) => {
          await lock(db, id);
          const {
            rows: [m],
          } = await db.query(
            "SELECT role FROM memberships WHERE group_id=$1 AND user_id=$2 AND status='active'",
            [id, user],
          );
          if (!m) fail(404);
          if (path !== 'membership' && m.role !== 'owner') fail(403);
          if (path === 'invites') {
            const { channel, email, phone } = body;
            if (
              !['link', 'email', 'phone'].includes(channel) ||
              Object.keys(body).length !== (channel === 'link' ? 1 : 2)
            )
              fail(400);
            if (
              channel === 'email' &&
              (typeof email !== 'string' ||
                !/^\S+@\S+\.\S+$/.test(email) ||
                email.length > 254)
            )
              fail(400);
            if (
              channel === 'phone' &&
              (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone))
            )
              fail(400);
            const token = randomBytes(32).toString('hex');
            const {
              rows: [row],
            } = await db.query(
              'INSERT INTO group_invites(group_id,channel,recipient,token_hash) VALUES($1,$2,$3,$4) RETURNING id,expires_at AS "expiresAt"',
              [
                id,
                channel,
                channel === 'link'
                  ? null
                  : channel === 'email'
                    ? email.toLowerCase()
                    : phone,
                hash(token),
              ],
            );
            return { ...row, status: 'created', link: '/join#' + token };
          }
          if (path === 'membership' && m.role === 'owner') fail(409);
          const target =
            path === 'membership'
              ? user
              : uuid(path === 'owner' ? body.newOwnerId : params.userId);
          if (path === 'owner') {
            if (target === user) fail(409);
            await db.query(
              "UPDATE memberships SET role='member' WHERE group_id=$1 AND user_id=$2",
              [id, user],
            );
          }
          const change =
            path === 'owner'
              ? "role='owner'"
              : path === 'membership'
                ? "status='left'"
                : "status='removed'";
          const result = await db.query(
            'UPDATE memberships SET updated_at=now(),' +
              change +
              " WHERE group_id=$1 AND user_id=$2 AND role='member' AND status='active'",
            [id, target],
          );
          if (!result.rowCount) fail(409);
          await bump(db, id, target, path === 'owner' ? 'transferred' : path === 'membership' ? 'left' : 'removed');
        });
        if (invite) return reply.code(201).send(invite);
        if (path === 'owner')
          return getGroupById(id, user, (await policy()).min_size);
        return reply.code(204).send();
      },
    });
  }
  for (const method of ['GET', 'POST'] as const) {
    app.route({
      method,
      url: '/v1/groups/invites/' + (method === 'GET' ? 'preview' : 'response'),
      handler: async (r, reply) => {
        const token = r.headers['invite-token'],
          u = actor(r)!;
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
          fail(400);
        const preview = await transaction(async (db) => {
          const key = hash(token);
          const {
            rows: [ref],
          } = await db.query(
            'SELECT group_id FROM group_invites WHERE token_hash=$1',
            [key],
          );
          if (!ref) fail(404);
          const id = ref.group_id,
            g = await lock(db, id);
          const {
            rows: [i],
          } = await db.query(
            'SELECT * FROM group_invites WHERE token_hash=$1 AND expires_at>clock_timestamp() FOR UPDATE',
            [key],
          );
          if (!i) fail(404);
          if (
            (i.channel === 'email' && i.recipient !== u.email) ||
            (i.channel === 'phone' && i.recipient !== u.phone)
          )
            fail(403);
          const decision = (r.body as { decision?: string } | undefined)
            ?.decision;
          if (i.decision) {
            if (
              method === 'POST' &&
              i.decision === decision &&
              i.decided_by === u.id
            )
              return;
            fail(409);
          }
          if (method === 'GET')
            return {
              groupName: g.name,
              channel: i.channel,
              expiresAt: i.expires_at,
            };
          if (decision !== 'accept' && decision !== 'decline') fail(400);
          if (decision === 'accept') {
            const {
              rows: [p],
            } = await db.query(
              'SELECT * FROM group_policy WHERE singleton FOR SHARE',
            );
            if (!(await eligible(u, p))) fail(403);
            const {
              rows: [count],
            } = await db.query(
              "SELECT count(*)::int AS n FROM memberships WHERE group_id=$1 AND status='active'",
              [id],
            );
            if (count.n >= p.max_size) fail(409);
            const added = await db.query(
              `INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT(group_id,user_id) DO UPDATE SET status='active', role='member',joined_at=now(),updated_at=now() WHERE memberships.status!='active'`,
              [id, u.id],
            );
            if (!added.rowCount) fail(409);
            await bump(db, id, u.id, 'joined');
          }
          // An invitation can expire during the RPC. Roll back the membership too.
          const consumed = await db.query(
            'UPDATE group_invites SET decision=$1,decided_by=$2 WHERE id=$3 AND expires_at>clock_timestamp()',
            [decision, u.id, i.id],
          );
          if (!consumed.rowCount) fail(404);
        });
        return preview ?? reply.code(204).send();
      },
    });
  }
}
