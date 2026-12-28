# 05. Sweeper, ending and removal

Previous: [Tokens](04-tokens-and-security.md) · [Index](README.md) · Next: [Policy and wiring](06-policy-events-wiring.md)

Source: [calls.ts](../../../services/calls/src/calls.ts),
[sweeper.ts](../../../services/calls/src/sweeper.ts).

## Exactly one `call.ended`

```ts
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

  await db.query('UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND left_at IS NULL', [call.id]);
  await queueEvent(db, 'call.ended', call, requestId);

  return true;
}
```

A leave, an "end" button and the sweeper may all try at once. The `UPDATE` only
matches a call that is not yet ended, so exactly one of them changes a row and
queues the event.

## Leave and end

```ts
/** Leave a call; repeating it is harmless and the last person ends the call. */
export async function leaveCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; requestId: string },
): Promise<void> {
  const ended = await transaction(pool, async db => {
    const call = await lockCall(db, input.groupId, input.callId);

    if (call.status === 'ended') return false;

    const left = await db.query(
      'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL',
      [call.id, actor.userId],
    );

    return left.rowCount ? endIfEmpty(db, call, input.requestId) : false;
  });

  // The database is already correct; a failure here is repaired by the sweeper.
  await liveKit.removeParticipant(input.callId, actor.userId)
    .catch(() => console.warn('Call participant removal will be retried'));

  if (ended) await deleteRoom(pool, liveKit, input.callId);
}

/** End a call for everyone; only its starter or the group owner may do this. */
export async function endCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; callId: string; requestId: string },
): Promise<void> {
  const ended = await transaction(pool, async db => {
    const call = await lockCall(db, input.groupId, input.callId);

    // Role 2 is ROLE_OWNER in the internal protobuf contract.
    if (call.started_by !== actor.userId && actor.member.role !== 2) return fail(403, 'END_DENIED');

    return endInTransaction(db, call, 'ended_by_user', input.requestId);
  });

  if (ended) await deleteRoom(pool, liveKit, input.callId);
}
```

The database changes first and is the truth. LiveKit cleanup happens after; if it
fails, the sweeper repeats it. Leaving twice returns 204 both times. Only the
starter or the group owner may end for everyone.

## Why a sweeper exists

A closed tab or a crash may send no "leave". The sweeper runs every 5 seconds.
[LiveKit webhooks](10-livekit-webhooks.md) can shorten the 30 seconds below.

| Rule | Action |
| --- | --- |
| past `expires_at` | end (`expired`) |
| still `ringing` after 60 s | end (`unanswered`) |
| participant no longer a group member | mark left and remove |
| connected but not recorded | remove |
| recorded but absent from LiveKit over 30 s | mark left |
| people had joined, none left | end (`empty`) |
| ended call whose room still exists | delete room |

"Still ringing" means fewer than two different people ever joined.

## One live call

```ts
/** Apply every time, membership and presence rule to one live call. */
async function sweepCall(pool: Pool, liveKit: LiveKit, membership: Membership, call: LiveCall) {
  const requestId = randomUUID();
  const reason: EndReason | undefined = call.expired ? 'expired' : call.unanswered ? 'unanswered' : undefined;

  if (reason) {
    const ended = await onLiveCall(pool, call.id, (db, row) => endInTransaction(db, row, reason, requestId));

    if (ended) await deleteRoom(pool, liveKit, call.id);
    return;
  }

  const present = (await pool.query<{ user_id: string }>(
    'SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL',
    [call.id],
  )).rows;

  const lost = await Promise.all(present.map(async ({ user_id: userId }) => {
    try {
      return (await membership.check(call.group_id, userId)).active ? undefined : userId;
    } catch (error) {
      // "Unknown group" is a real answer. Any other error is an outage: keep the person.
      return (error as { statusCode?: number }).statusCode === 404 ? userId : undefined;
    }
  }));

  // One statement for everyone, so parallel checks never take extra pool connections.
  await pool.query(
    'UPDATE call_participants SET left_at=now() WHERE call_id=$1 AND user_id=ANY($2::uuid[])',
    [call.id, lost.filter(Boolean)],
  );

  // LiveKit is listed before the database is read, so a brand-new joiner is never removed.
  // If listing fails it throws here, and nobody is wrongly counted as absent.
  const connected = await liveKit.listParticipants(call.id);
  const joined = new Set((await pool.query<{ user_id: string }>(
    'SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL',
    [call.id],
  )).rows.map(row => row.user_id));

  // Removal does not cancel an issued token, so uninvited reconnects are removed every tick.
  for (const identity of connected) {
    if (!joined.has(identity)) {
      await liveKit.removeParticipant(call.id, identity)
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
```

`Promise.all` starts all membership checks together and waits for every answer,
so eight members cost about as long as one. An outage in Groups must not throw
everyone out of their calls, so only a real "no" removes someone. `new Set(...)`
is a collection with fast `has` checks.

## One pass

```ts
/** Run one pass; an advisory lock stops several instances from sweeping together. */
export async function sweep(pool: Pool, liveKit: LiveKit, membership: Membership): Promise<void> {
  const lock = await pool.connect();
  let locked = false;

  try {
    locked = (await lock.query(`SELECT pg_try_advisory_lock(hashtext('calls:sweeper')) AS ok`)).rows[0].ok;

    if (!locked) return;

    const calls = (await pool.query<LiveCall>(
      `SELECT *, expires_at<=now() AS expired,
       status='ringing' AND created_at<=now()-make_interval(secs=>$1) AS unanswered
       FROM calls WHERE status<>'ended' ORDER BY created_at`,
      [RING_SECONDS],
    )).rows;

    // Each worker uses at most one connection at a time: 4 plus the lock leaves half of the pool of 10 for users.
    const queue = [...calls];
    await Promise.all(Array.from({ length: PARALLEL_CALLS }, async () => {
      for (let call = queue.shift(); call; call = queue.shift()) {
        // One broken call must not block the others.
        await sweepCall(pool, liveKit, membership, call)
          .catch(() => console.warn('Call sweep will be retried'));
      }
    }));

    const rooms = (await pool.query<{ id: string }>(
      `SELECT id FROM calls WHERE status='ended' AND NOT room_deleted ORDER BY ended_at DESC LIMIT 100`,
    )).rows;

    for (const room of rooms) await deleteRoom(pool, liveKit, room.id);
  } finally {
    if (locked) await lock.query(`SELECT pg_advisory_unlock(hashtext('calls:sweeper'))`).catch(() => {});
    lock.release();
  }
}
```

`pg_try_advisory_lock` returns immediately with true or false, so when several
copies of the service run, only one sweeps at a time. `.catch` on each call keeps
one failure from stopping the rest.

Four small "workers" take calls from one queue, so at most four calls are swept
at once. The database pool has 10 connections: the sweeper lock holds one, and
each worker uses at most one at a time. `??=` in
[routes.ts](../../../services/calls/src/routes.ts) starts a new pass only if the
previous one has finished.

## Switching calls off

An admin can disable calls by policy. That now applies to running calls too: joining
returns `403 CALLS_DISABLED`, and the sweeper ends the call with reason `disabled`.
The query asks `call_effective_policy(region, organization_id)` for each live call, the
same function that decides whether a new call may start. `COALESCE(..., true)` means a
missing setting leaves the call running.

Previous: [Tokens](04-tokens-and-security.md) · [Index](README.md) · Next: [Policy and wiring](06-policy-events-wiring.md)
