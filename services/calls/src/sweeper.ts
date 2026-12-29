import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  ABSENT_SECONDS,
  deleteRoom,
  endIfEmpty,
  endInTransaction,
  onLiveCall,
  RING_SECONDS,
  type CallRow,
  type EndReason,
} from './calls.js';
import type { LiveKit } from './livekit.js';
import type { Membership } from './membership.js';

// How many calls are checked at the same time.
const PARALLEL_CALLS = 4;

/** A call with flags saying why it may have to end. */
type LiveCall = CallRow & { expired: boolean; unanswered: boolean; disabled: boolean };

/** Apply every time, membership and presence rule to one live call. */
async function sweepCall(pool: Pool, liveKit: LiveKit, membership: Membership, call: LiveCall) {
  const requestId = randomUUID();

  const reason: EndReason | undefined = call.disabled
    ? 'disabled'
    : call.expired
      ? 'expired'
      : call.unanswered
        ? 'unanswered'
        : undefined;

  if (reason) {
    const ended = await onLiveCall(pool, call.id, (db, row) =>
      endInTransaction(db, row, reason, requestId),
    );

    if (ended) await deleteRoom(pool, liveKit, call.id);

    return;
  }

  const present = (
    await pool.query<{ user_id: string }>(
      'SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL',
      [call.id],
    )
  ).rows;

  const lost = await Promise.all(
    present.map(async ({ user_id: userId }) => {
      try {
        return (await membership.check(call.group_id, userId)).active ? undefined : userId;
      } catch (error) {
        // "Unknown group" is a real answer. Any other error is an outage: keep the person.
        return (error as { statusCode?: number }).statusCode === 404 ? userId : undefined;
      }
    }),
  );

  // One statement for everyone, so parallel checks never take extra pool connections.
  await pool.query(
    'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND user_id=ANY($2::uuid[])',
    [call.id, lost.filter(Boolean)],
  );

  // LiveKit is listed before the database is read, so a brand-new joiner is never removed.
  // If listing fails it throws here, and nobody is wrongly counted as absent.
  const connected = await liveKit.listParticipants(call.id);

  const joined = new Set(
    (
      await pool.query<{ user_id: string }>(
        'SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL',
        [call.id],
      )
    ).rows.map(row => row.user_id),
  );

  // Removal does not cancel an issued token, so uninvited reconnects are removed every tick.
  for (const identity of connected) {
    if (!joined.has(identity)) {
      await liveKit
        .removeParticipant(call.id, identity)
        .catch(() => console.warn('Call participant removal will be retried'));
    }
  }

  await pool.query(
    'UPDATE call_participants SET last_seen_at=now() WHERE call_id=$1 AND left_at IS NULL AND user_id=ANY($2::uuid[])',
    [call.id, connected.filter(identity => joined.has(identity))],
  );

  const ended = await onLiveCall(pool, call.id, async (db, row) => {
    await db.query(
      `UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND left_at IS NULL
       AND last_seen_at<now()-make_interval(secs=>$2) AND NOT user_id=ANY($3::uuid[])`,
      [row.id, ABSENT_SECONDS, connected.filter(identity => joined.has(identity))],
    );

    return endIfEmpty(db, row, requestId);
  });

  if (ended) await deleteRoom(pool, liveKit, call.id);
}

/** Run one pass; an advisory lock stops several instances from sweeping together. */
export async function sweep(pool: Pool, liveKit: LiveKit, membership: Membership): Promise<void> {
  const lock = await pool.connect();
  let locked = false;

  try {
    locked = (await lock.query(`SELECT pg_try_advisory_lock(hashtext('calls:sweeper')) AS ok`))
      .rows[0].ok;

    if (!locked) return;

    const calls = (
      await pool.query<LiveCall>(
        `SELECT *, expires_at<=now() AS expired,
       NOT COALESCE((SELECT (settings->>'enabled')::boolean
         FROM call_effective_policy(calls.region, calls.organization_id::text)), true) AS disabled,
       status='ringing' AND created_at<=now()-make_interval(secs=>$1) AS unanswered
       FROM calls WHERE status<>'ended' ORDER BY created_at`,
        [RING_SECONDS],
      )
    ).rows;

    // Each worker uses at most one connection at a time: 4 plus the lock leaves half of the pool of 10 for users.
    const queue = [...calls];

    await Promise.all(
      Array.from({ length: PARALLEL_CALLS }, async () => {
        for (let call = queue.shift(); call; call = queue.shift()) {
          // One broken call must not block the others.
          await sweepCall(pool, liveKit, membership, call).catch(() =>
            console.warn('Call sweep will be retried'),
          );
        }
      }),
    );

    const rooms = (
      await pool.query<{ id: string }>(
        `SELECT id FROM calls WHERE status='ended' AND NOT room_deleted ORDER BY ended_at DESC LIMIT 100`,
      )
    ).rows;

    for (const room of rooms) await deleteRoom(pool, liveKit, room.id);
  } finally {
    if (locked) {
      await lock.query(`SELECT pg_advisory_unlock(hashtext('calls:sweeper'))`).catch(() => {});
    }

    lock.release();
  }
}
