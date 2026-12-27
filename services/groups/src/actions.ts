import { groupPolicyRoutes } from './policies.js';
import { identityClients } from './eligibility.js';
import { approvalRoutes, askParent, isWaiting } from './approvals.js';
import { blockRoutes } from './blocks.js';
import { childRoutes } from './children.js';
import { classRoutes } from './classes.js';
import { addMember, bump, fail, joinPolicy, lock, requireSeat, transaction } from './joining.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, createHash } from 'node:crypto';
import { getPool } from './db.js';
import { getGroupById } from './repositories/group.repository.js';
import { memberFor, memberMode, adminFor } from '../../../packages/member-auth/requests.js';

// Registered only for loopback development. Contacts come from fixtures, never the invite response.
/** Who is calling: a signed-in member or admin, or a fixture user in loopback development. */
export function actor(r: FastifyRequest) {
  if (memberMode()) {
    const admin = adminFor(r);

    if (admin) {
      return { id: admin.userId, email: '', phone: undefined, age: undefined, admin: true };
    }

    const member = memberFor(r);
    if (!member?.email) return;

    return {
      id: member.userId,
      // Invitations store email recipients in lower case, so match the same case here.
      email: member.email.toLowerCase(),
      phone: undefined,
      age: undefined,
      admin: false,
    };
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

/** Invite tokens are stored only as this hash, so a database leak exposes no usable link. */
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const base = '/v1/groups/:groupId';
// The reply to a teen who accepted: the parent must answer before they become a member.
const waiting = { status: 'waiting_for_parent' };

/** Require a UUID and return it in lower case. */
function uuid(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  ) {
    fail(400);
  }

  return value.toLowerCase();
}

/** Register member list, invite, removal, ownership transfer and invite-response routes. */
export function registerActions(
  app: FastifyInstance,
  clients: ReturnType<typeof identityClients> = identityClients(app),
) {
  const { eligible, children, names, teacher } = clients;

  groupPolicyRoutes(app);

  /** Id of the caller, for routes registered after authentication has already run. */
  const userId = (request: unknown) => actor(request as FastifyRequest)!.id;

  approvalRoutes(app, { userId, children, eligible });
  childRoutes(app, { userId, children });
  blockRoutes(app, { userId });
  classRoutes(app, { actor: request => actor(request)!, teacher, names });

  app.get(base + '/members', async (r) => {
    const id = uuid((r.params as Record<string, string>).groupId);

    const { rows } = await getPool().query(
      `SELECT m.user_id AS "userId", m.role, m.user_id::text AS "displayName" FROM memberships m JOIN groups g ON g.id=m.group_id WHERE NOT g.is_disabled AND m.group_id=$1 AND m.status='active' AND EXISTS(SELECT 1 FROM memberships WHERE group_id=$1 AND user_id=$2 AND status='active')`,
      [id, actor(r)!.id],
    );

    if (!rows.length) fail(404);

    // Names are looked up only after the membership check, with no transaction held.
    const found = await names(rows.map(row => row.userId)).catch(() => []);
    const displayNames = new Map(found.map(account => [account.id, account.displayName]));
    let missing = false;

    const items = rows.map(row => {
      const displayName = displayNames.get(row.userId);
      if (!displayName) missing = true;

      // The list must still load without Identity, so the id stays as a placeholder.
      return { ...row, displayName: displayName || row.displayName };
    });

    if (missing) r.log.warn('Member display names unavailable; returning ids');

    return { items };
  });

  // Four owner or member actions that share one transaction and authorization shape.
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
          // Lock the group so two membership changes cannot run at once.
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
            ) {
              fail(400);
            }

            if (
              channel === 'email' &&
              (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email) || email.length > 254)
            ) {
              fail(400);
            }

            if (
              channel === 'phone' &&
              (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone))
            ) {
              fail(400);
            }

            const token = randomBytes(32).toString('hex');

            const {
              rows: [row],
            } = await db.query(
              'INSERT INTO group_invites(group_id,channel,recipient,token_hash) VALUES($1,$2,$3,$4) RETURNING id,expires_at AS "expiresAt"',
              [
                id,
                channel,
                channel === 'link' ? null : channel === 'email' ? email.toLowerCase() : phone,
                hash(token),
              ],
            );

            return { ...row, status: 'created', link: '/join#' + token };
          }

          // An owner must transfer ownership before leaving.
          if (path === 'membership' && m.role === 'owner') fail(409);

          const target =
            path === 'membership' ? user : uuid(path === 'owner' ? body.newOwnerId : params.userId);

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

          await bump(
            db,
            id,
            target,
            path === 'owner' ? 'transferred' : path === 'membership' ? 'left' : 'removed',
          );
        });

        if (invite) return reply.code(201).send(invite);
        if (path === 'owner') return getGroupById(id, user);

        return reply.code(204).send();
      },
    });
  }

  // GET previews an invite; POST accepts or declines it.
  for (const method of ['GET', 'POST'] as const) {
    app.route({
      method,
      url: '/v1/groups/invites/' + (method === 'GET' ? 'preview' : 'response'),
      handler: async (r, reply) => {
        const token = r.headers['invite-token'],
          u = actor(r)!;

        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) fail(400);

        const preview = await transaction(async (db) => {
          const key = hash(token);

          const {
            rows: [ref],
          } = await db.query('SELECT group_id FROM group_invites WHERE token_hash=$1', [key]);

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
          ) {
            fail(403);
          }

          const decision = (r.body as { decision?: string } | undefined)?.decision;

          // Repeating the same answer is safe; changing it is refused.
          if (i.decision) {
            if (method === 'POST' && i.decision === decision && i.decided_by === u.id) {
              return decision === 'accept' && (await isWaiting(db, id, u.id)) ? waiting : undefined;
            }

            fail(409);
          }

          if (method === 'GET') {
            return {
              groupName: g.name,
              channel: i.channel,
              expiresAt: i.expires_at,
            };
          }

          if (decision !== 'accept' && decision !== 'decline') fail(400);
          let needsParent = false;

          if (decision === 'accept') {
            const policy = await joinPolicy(db, g);
            const join = await eligible(u, policy);
            if (!join.eligible) fail(403);
            await requireSeat(db, id, u.id, policy);
            needsParent = join.needsParent;

            if (needsParent) await askParent(db, id, u.id);
            else await addMember(db, id, u.id);
          }

          // An invitation can expire during the RPC. Roll back the membership too.
          const consumed = await db.query(
            'UPDATE group_invites SET decision=$1,decided_by=$2 WHERE id=$3 AND expires_at>clock_timestamp()',
            [decision, u.id, i.id],
          );

          if (!consumed.rowCount) fail(404);

          return needsParent ? waiting : undefined;
        });

        if (preview === waiting) reply.code(202);

        return preview ?? reply.code(204).send();
      },
    });
  }
}
