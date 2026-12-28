import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { askParent, isWaiting } from './approvals.js';
import { getPool } from './db.js';
import type { JoinDecision } from './eligibility.js';
import {
  addMember,
  fail,
  joinPolicy,
  lock,
  requireSeat,
  transaction,
  type JoinPolicy,
  type LockedGroup,
} from './joining.js';

/** The caller; the address comes from a verified sign-in, never from the request. */
type Invitee = { id: string; email: string; age?: number };
type Eligible = (user: Invitee, policy: JoinPolicy) => Promise<JoinDecision>;

/** One saved invitation, locked until the answer is stored. */
export interface LockedInvite {
  id: string;
  channel: 'link' | 'email' | 'phone';
  recipient: string | null;
  expires_at: Date;
  decision: 'accept' | 'decline' | null;
  decided_by: string | null;
}

/** Lock the circle first and then its invitation, found by link hash or by id. */
export async function lockInvite(
  db: PoolClient,
  column: 'token_hash' | 'id',
  value: string,
): Promise<{ group: LockedGroup; invite: LockedInvite }> {
  const {
    rows: [found],
  } = await db.query(`SELECT group_id FROM group_invites WHERE ${column}=$1`, [value]);

  if (!found) fail(404);

  const group = await lock(db, found.group_id);

  const {
    rows: [invite],
  } = await db.query<LockedInvite>(
    `SELECT * FROM group_invites WHERE ${column}=$1 AND expires_at>clock_timestamp() FOR UPDATE`,
    [value],
  );

  if (!invite) fail(404);

  return { group, invite };
}

/** Save one answer after the recipient was checked. Returns true while a parent must still approve. */
export async function answerInvite(
  db: PoolClient,
  { group, invite }: { group: LockedGroup; invite: LockedInvite },
  user: Invitee,
  decision: unknown,
  eligible: Eligible,
): Promise<boolean> {
  // Repeating the same answer is safe; changing it is refused.
  if (invite.decision) {
    if (invite.decision !== decision || invite.decided_by !== user.id) fail(409);

    return decision === 'accept' && (await isWaiting(db, group.id, user.id));
  }

  if (decision !== 'accept' && decision !== 'decline') fail(400);

  // A member opening a link meant for someone else, such as its owner, must not use it up.
  const member = await db.query(
    "SELECT 1 FROM memberships WHERE group_id=$1 AND user_id=$2 AND status='active'",
    [group.id, user.id],
  );

  if (member.rowCount) fail(409);
  let needsParent = false;

  if (decision === 'accept') {
    const policy = await joinPolicy(db, group);
    const join = await eligible(user, policy);
    if (!join.eligible) fail(403);
    await requireSeat(db, group.id, user.id, policy);
    needsParent = join.needsParent;

    if (needsParent) await askParent(db, group.id, user.id);
    else await addMember(db, group.id, user.id);
  }

  // An invitation can expire during the RPC. Roll back the membership too.
  const consumed = await db.query(
    'UPDATE group_invites SET decision=$1,decided_by=$2 WHERE id=$3 AND expires_at>clock_timestamp()',
    [decision, user.id, invite.id],
  );

  if (!consumed.rowCount) fail(404);

  return needsParent;
}

/** "Invitations for you": list and answer invitations sent to the caller's verified address. */
export function myInviteRoutes(
  app: FastifyInstance,
  options: { actor(request: Pick<FastifyRequest, 'headers'>): Invitee; eligible: Eligible },
): void {
  app.get('/v1/groups/invites/mine', async request => {
    const user = options.actor(request);

    // Only the newest invitation of each circle counts, so an answered one hides older copies.
    const { rows } = await getPool().query<{ id: string; groupName: string; expiresAt: Date }>(
      `SELECT latest.id,g.name AS "groupName",latest.expires_at AS "expiresAt"
       FROM (
         SELECT DISTINCT ON (group_id) id,group_id,expires_at,decision
         FROM group_invites WHERE channel='email' AND recipient=$1
         ORDER BY group_id,expires_at DESC,id DESC
       ) latest JOIN groups g ON g.id=latest.group_id
       WHERE latest.decision IS NULL AND latest.expires_at>now() AND NOT g.is_disabled
         AND NOT EXISTS (SELECT 1 FROM memberships m
           WHERE m.group_id=g.id AND m.user_id=$2 AND m.status='active')
       ORDER BY latest.expires_at DESC,latest.id LIMIT 100`,
      [user.email, user.id],
    );

    return { items: rows };
  });

  app.post<{ Params: { inviteId: string }; Body: { decision: 'accept' | 'decline' } }>(
    '/v1/groups/invites/:inviteId/response',
    {
      schema: {
        params: {
          type: 'object',
          required: ['inviteId'],
          properties: { inviteId: { type: 'string', format: 'uuid' } },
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
      const user = options.actor(request);

      const waiting = await transaction(async db => {
        const found = await lockInvite(db, 'id', request.params.inviteId);

        // Somebody else's invitation looks exactly like an unknown one.
        if (found.invite.channel !== 'email' || found.invite.recipient !== user.email) fail(404);

        return answerInvite(db, found, user, request.body.decision, options.eligible);
      });

      if (waiting) return reply.code(202).send({ status: 'waiting_for_parent' });

      return reply.code(204).send();
    },
  );
}
