import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { groupInvalidation } from '../../../packages/events/group.js';
import { fail } from './errors.js';
import type { LiveKit, RoomGrant } from './livekit.js';
import type { Member } from './membership.js';

export interface CallRow {
  id: string;
  group_id: string;
  mode: 'audio' | 'video';
  status: 'ringing' | 'active' | 'ended';
  started_by: string;
  callee_id: string | null;
  max_participants: number;
  region: string;
  organization_id: string | null;
  created_at: Date;
  expires_at: Date;
}

/** How long people are rung; the sweeper ends an unanswered call at the same moment. */
export const RING_SECONDS = 60;

/** How long a person may be missing from the room before the sweeper marks them left. */
export const ABSENT_SECONDS = 30;

export type EndReason = 'ended_by_user' | 'empty' | 'expired' | 'unanswered' | 'declined' | 'disabled';

/** True for any member in a group call, or either of the two people in a one-to-one call. */
function canAccess(call: CallRow, userId: string): boolean {
  const actor = userId.toLowerCase();

  return !call.callee_id || call.started_by === actor || call.callee_id === actor;
}

/** Run work in one database transaction and undo all of it on any error. */
export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');
    const result = await work(db);

    await db.query('COMMIT');

    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

/** Describe a call to one member, with only the public fields and their own answer. */
async function callView(db: Pool | PoolClient, call: CallRow, userId: string) {
  const {
    rows: [answers],
  } = await db.query<{
    present: boolean | null;
    declined: boolean;
    declines: number;
  }>(
    `SELECT (SELECT left_at IS NULL FROM call_participants WHERE call_id=$1 AND user_id=$2) AS present,
       count(*) FILTER (WHERE user_id=$2)>0 AS declined,count(*)::int AS declines
     FROM call_declines WHERE call_id=$1`,
    [call.id, userId],
  );

  // "present" is null when this person never joined.
  const response = answers.present
    ? 'joined'
    : answers.declined
      ? 'declined'
      : answers.present === false
        ? 'left'
        : 'none';

  return {
    id: call.id,
    mode: call.mode,
    status: call.status,
    expiresAt: call.expires_at.toISOString(),
    startedBy: call.started_by,
    ringsUntil: new Date(call.created_at.getTime() + RING_SECONDS * 1000).toISOString(),
    response,
    declinedCount: answers.declines,
    ...(call.callee_id ? { calleeId: call.callee_id } : {}),
  };
}

/** Save a call event in the same transaction as the change that caused it. */
async function queueEvent(
  db: PoolClient,
  type: 'call.ringing' | 'call.changed' | 'call.ended',
  call: CallRow,
  requestId: string,
  answeredIds?: string[],
): Promise<void> {
  const event = {
    id: randomUUID(),
    type,
    version: 1,
    source: 'calls',
    occurredAt: new Date().toISOString(),
    subject: call.id,
    requestId,
    data: {
      groupId: call.group_id,
      callId: call.id,
      ...(answeredIds ? { answeredIds } : {}),
      ...(type === 'call.ringing' ? {
        callerId: call.started_by,
        ...(call.callee_id ? { calleeId: call.callee_id } : {}),
        ringsUntil: new Date(Math.min(call.created_at.getTime() + RING_SECONDS * 1000, call.expires_at.getTime())).toISOString(),
      } : {}),
    },
  };

  groupInvalidation(event);
  await db.query('INSERT INTO call_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);
}

/** Return the call id already stored for this retry key, or nothing for a new request. */
async function receipt(
  db: PoolClient,
  actor: string,
  operation: 'start' | 'join',
  key: string,
  payload: string[],
): Promise<{ callId?: string; save(callId: string): Promise<void> }> {
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  // Two copies of the same request must not both see "no receipt yet".
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    JSON.stringify(['calls', actor, operation, key]),
  ]);

  const prior = (
    await db.query(
      'SELECT hash,call_id FROM call_receipts WHERE actor=$1 AND operation=$2 AND key=$3',
      [actor, operation, key],
    )
  ).rows[0];

  if (prior && prior.hash !== hash) return fail(409, 'IDEMPOTENCY_CONFLICT');

  return {
    callId: prior?.call_id,
    /** Remember which call this key produced. */
    async save(callId: string) {
      await db.query('INSERT INTO call_receipts VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [
        actor,
        operation,
        key,
        hash,
        callId,
      ]);
    },
  };
}

/** Lock one call row so that joins, leaves and endings happen one at a time. */
async function lockCall(
  db: PoolClient,
  groupId: string,
  callId: string,
  userId: string,
): Promise<CallRow> {
  const call = (
    await db.query<CallRow>('SELECT * FROM calls WHERE id=$1 AND group_id=$2 FOR UPDATE', [
      callId,
      groupId,
    ])
  ).rows[0];

  if (!call || !canAccess(call, userId)) return fail(404, 'UNKNOWN_CALL');

  return call;
}

/** Mark a call ended and queue its single call.ended event; false if it already ended. */
export async function endInTransaction(
  db: PoolClient,
  call: CallRow,
  reason: EndReason,
  requestId: string,
): Promise<boolean> {
  // Only the transaction that changes the status may queue the event.
  const ended = await db.query(
    `UPDATE calls SET status='ended',ended_at=now(),end_reason=$2 WHERE id=$1 AND status<>'ended'`,
    [call.id, reason],
  );

  if (!ended.rowCount) return false;

  await db.query(
    'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND left_at IS NULL',
    [call.id],
  );

  // Notifications tells everyone else that they missed the call. The limit keeps the event small.
  const answered = await db.query<{ user_id: string }>(
    `SELECT user_id FROM call_participants WHERE call_id=$1
     UNION SELECT user_id FROM call_declines WHERE call_id=$1 LIMIT 200`,
    [call.id],
  );

  await queueEvent(db, 'call.ended', call, requestId, answered.rows.map(row => row.user_id));

  return true;
}

/** Lock a call that is still live and run one change on it. */
export function onLiveCall<T>(
  pool: Pool,
  callId: string,
  work: (db: PoolClient, call: CallRow) => Promise<T>,
) {
  return transaction(pool, async db => {
    const call = (
      await db.query<CallRow>(`SELECT * FROM calls WHERE id=$1 AND status<>'ended' FOR UPDATE`, [
        callId,
      ])
    ).rows[0];

    return call ? work(db, call) : undefined;
  });
}

/** End the call when people had joined it and none of them is still in it. */
export async function endIfEmpty(
  db: PoolClient,
  call: CallRow,
  requestId: string,
): Promise<boolean> {
  const {
    rows: [count],
  } = await db.query(
    `SELECT count(*)::int AS joined,count(*) FILTER (WHERE left_at IS NULL)::int AS present
     FROM call_participants WHERE call_id=$1`,
    [call.id],
  );

  return count.joined > 0 && count.present === 0
    ? endInTransaction(db, call, 'empty', requestId)
    : false;
}

/** Delete the LiveKit room of an ended call; the sweeper retries if this fails. */
export async function deleteRoom(pool: Pool, liveKit: LiveKit, callId: string): Promise<void> {
  try {
    await liveKit.deleteRoom(callId);
    await pool.query('UPDATE calls SET room_deleted=true WHERE id=$1', [callId]);
  } catch {
    console.warn('Call room cleanup will be retried');
  }
}

export interface Actor {
  userId: string;
  member: Member;
}

/** Start the group's only live call, with its LiveKit room and ringing event. */
export function startCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: {
    groupId: string;
    mode: 'audio' | 'video';
    calleeId?: string;
    key: string;
    requestId: string;
  },
) {
  const { groupId, mode, calleeId, key, requestId } = input;
  const payload = calleeId ? [groupId, mode, calleeId] : [groupId, mode];

  return transaction(pool, async db => {
    const retry = await receipt(db, actor.userId, 'start', key, payload);

    if (retry.callId) {
      const call = (await db.query<CallRow>('SELECT * FROM calls WHERE id=$1', [retry.callId]))
        .rows[0];

      return callView(db, call, actor.userId);
    }

    const {
      rows: [policy],
    } = await db.query('SELECT settings FROM call_effective_policy($1,$2)', [
      actor.member.region,
      actor.member.organizationId ?? null,
    ]);

    if (!policy.settings.enabled) return fail(403, 'CALLS_DISABLED');

    // Lock order is always retry key, then group, so two starts cannot deadlock.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['calls:group:' + groupId]);

    const live = (
      await db.query<CallRow & { expired: boolean }>(
        `SELECT *,expires_at<=now() AS expired FROM calls WHERE group_id=$1 AND status<>'ended' FOR UPDATE`,
        [groupId],
      )
    ).rows[0];

    if (live && !live.expired) {
      return fail(409, canAccess(live, actor.userId) ? 'CALL_ALREADY_ACTIVE' : 'CIRCLE_BUSY');
    }

    // An expired call the sweeper has not reached yet must not block a new one.
    // Its room stays marked as not deleted, so the sweeper removes it.
    if (live) await endInTransaction(db, live, 'expired', requestId);

    const call = (
      await db.query<CallRow>(
        `INSERT INTO calls(id,group_id,region,organization_id,mode,status,started_by,callee_id,max_participants,expires_at)
       VALUES($1,$2,$3,$4,$5,'ringing',$6,$7,$8,now()+make_interval(secs=>$9)) RETURNING *`,
        [
          randomUUID(),
          groupId,
          actor.member.region,
          actor.member.organizationId ?? null,
          mode,
          actor.userId,
          calleeId ?? null,
          calleeId ? 2 : policy.settings.callMaxParticipants,
          policy.settings.callMaxSeconds,
        ],
      )
    ).rows[0];

    await retry.save(call.id);
    await queueEvent(db, 'call.ringing', call, requestId);

    // The room is created before COMMIT: without a room, no call or event may exist.
    try {
      await liveKit.createRoom(call.id, call.max_participants);
    } catch {
      return fail(503, 'DEPENDENCY_UNAVAILABLE');
    }

    return callView(db, call, actor.userId);
  });
}

/** Return the group's live call visible to this member, or 404 when there is none. */
export async function activeCall(pool: Pool, groupId: string, userId: string) {
  const call = (
    await pool.query<CallRow>(
      `SELECT * FROM calls
       WHERE group_id=$1::uuid AND status<>'ended' AND expires_at>now()
         AND (callee_id IS NULL OR started_by=$2::uuid OR callee_id=$2::uuid)`,
      [groupId, userId],
    )
  ).rows[0];

  return call ? callView(pool, call, userId) : fail(404, 'NO_ACTIVE_CALL');
}

/** Record the user as a participant within the cap, then issue a fresh room grant. */
export async function joinCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; key: string; requestId: string },
): Promise<RoomGrant> {
  const { groupId, callId, key, requestId } = input;

  await transaction(pool, async db => {
    const retry = await receipt(db, actor.userId, 'join', key, [groupId, callId]);
    // The row lock makes the count below safe when many people join together.
    const call = await lockCall(db, groupId, callId, actor.userId);

    if (call.status === 'ended' || call.expires_at.getTime() <= Date.now()) {
      return fail(409, 'CALL_ENDED');
    }

    // An admin may have turned calls off after this one started.
    const {
      rows: [policy],
    } = await db.query('SELECT settings FROM call_effective_policy($1,$2)', [
      call.region,
      call.organization_id,
    ]);

    if (!policy.settings.enabled) return fail(403, 'CALLS_DISABLED');

    const {
      rows: [present],
    } = await db.query(
      `SELECT count(*)::int AS total,count(*) FILTER (WHERE user_id=$2)::int AS mine
       FROM call_participants WHERE call_id=$1 AND left_at IS NULL`,
      [callId, actor.userId],
    );

    if (!present.mine && present.total >= call.max_participants) return fail(409, 'CALL_FULL');

    await db.query(
      `INSERT INTO call_participants(call_id,user_id) VALUES($1,$2)
       ON CONFLICT(call_id,user_id) DO UPDATE SET left_at=NULL,joined_at=now(),last_seen_at=now()`,
      [callId, actor.userId],
    );

    await db.query(
      `UPDATE calls SET status='active' WHERE id=$1 AND status='ringing'
       AND (SELECT count(*) FROM call_participants WHERE call_id=$1)>=2`,
      [callId],
    );

    // Joining replaces an earlier "no".
    await db.query('DELETE FROM call_declines WHERE call_id=$1 AND user_id=$2', [
      callId,
      actor.userId,
    ]);

    // Tells this person's other devices to stop ringing.
    if (!present.mine) await queueEvent(db, 'call.changed', call, requestId);

    await retry.save(callId);
  });

  // Signed after COMMIT, so anyone holding a token is already recorded as joined.
  return liveKit.grant(actor.userId, callId);
}

/** Say no to a call: stop ringing this person, or end a one-to-one call immediately. */
export async function declineCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; requestId: string },
): Promise<void> {
  const ended = await transaction(pool, async db => {
    const call = await lockCall(db, input.groupId, input.callId, actor.userId);

    // Nothing rings any more, so there is nothing to refuse.
    if (call.status === 'ended') return false;

    const present = await db.query(
      'SELECT 1 FROM call_participants WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL',
      [call.id, actor.userId],
    );

    if (present.rowCount) return fail(409, 'ALREADY_IN_CALL');

    const declined = await db.query(
      'INSERT INTO call_declines(call_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [call.id, actor.userId],
    );

    // Declining a one-to-one call ends it with only call.ended.
    if (call.callee_id) return endInTransaction(db, call, 'declined', input.requestId);

    // A repeated press changes nothing, so nobody needs to hear about it.
    if (declined.rowCount) await queueEvent(db, 'call.changed', call, input.requestId);

    return false;
  });

  if (ended) await deleteRoom(pool, liveKit, input.callId);
}

/** Leave a call; repeating it is harmless and ends a one-to-one call or an empty group call. */
export async function leaveCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; requestId: string },
): Promise<void> {
  const ended = await transaction(pool, async db => {
    const call = await lockCall(db, input.groupId, input.callId, actor.userId);

    if (call.status === 'ended') return false;

    const left = await db.query(
      'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL',
      [call.id, actor.userId],
    );

    if (!left.rowCount) return false;

    return call.callee_id
      ? endInTransaction(db, call, 'ended_by_user', input.requestId)
      : endIfEmpty(db, call, input.requestId);
  });

  // The database is already correct; a failure here is repaired by the sweeper.
  await liveKit
    .removeParticipant(input.callId, actor.userId)
    .catch(() => console.warn('Call participant removal will be retried'));

  if (ended) await deleteRoom(pool, liveKit, input.callId);
}

/** End a call for everyone; either person may end a one-to-one call. */
export async function endCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; requestId: string },
): Promise<void> {
  const ended = await transaction(pool, async db => {
    const call = await lockCall(db, input.groupId, input.callId, actor.userId);

    // Role 2 is ROLE_OWNER in the internal protobuf contract.
    if (!call.callee_id && call.started_by !== actor.userId && actor.member.role !== 2) {
      return fail(403, 'END_DENIED');
    }

    return endInTransaction(db, call, 'ended_by_user', input.requestId);
  });

  if (ended) await deleteRoom(pool, liveKit, input.callId);
}
