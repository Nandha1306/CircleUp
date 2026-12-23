# 03. Start and join, line by line

Previous: [Database](02-database.md) · [Index](README.md) · Next: [Tokens](04-tokens-and-security.md)

Source: [calls.ts](../../../services/calls/src/calls.ts),
[routes.ts](../../../services/calls/src/routes.ts).

## Membership comes first

```ts
  /** Validate the path ids, then confirm membership with Groups before any call work. */
  async function member(request: FastifyRequest, needsFeatures: boolean) {
    const userId = userOf(request);
    const { groupId, callId } = request.params as { groupId: string; callId?: string };

    if (!uuid.test(groupId) || (callId !== undefined && !uuid.test(callId))) return fail(400, 'INVALID_ID');

    const actor: Actor = {
      userId,
      member: await requireMember(membership, groupId.toLowerCase(), userId, needsFeatures),
    };

    return { actor, groupId: groupId.toLowerCase(), callId: callId?.toLowerCase() as string };
  }
```

`?:` in `{ callId?: string }` means "may be missing". The order matters: identify
the user, check the ids, ask Groups, and only then touch call data. If Groups is
down, the answer is 503. This is **failing closed**: when unsure, refuse.

## Transactions

```ts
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
```

A **transaction** makes several statements succeed or fail together. `<T>` is a
**generic**: the function returns whatever type `work` returns.

## Idempotency: safe retries

A phone may send "start", lose the network, and send it again. The client sends
the same `Idempotency-Key` header both times.

```ts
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
  const prior = (await db.query(
    'SELECT hash,call_id FROM call_receipts WHERE actor=$1 AND operation=$2 AND key=$3',
    [actor, operation, key],
  )).rows[0];

  if (prior && prior.hash !== hash) return fail(409, 'IDEMPOTENCY_CONFLICT');

  return {
    callId: prior?.call_id,
    /** Remember which call this key produced. */
    async save(callId: string) {
      await db.query(
        'INSERT INTO call_receipts VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [actor, operation, key, hash, callId],
      );
    },
  };
}
```

- The **advisory lock** is a named lock. Two copies of one request wait in line.
- The **hash** is a fingerprint of the payload. Same key, different payload: 409.
- Only the call id is stored. A retried join signs a **new** token.

## Start

```ts
/** Start the group's only live call, with its LiveKit room and ringing event. */
export function startCall(
  pool: Pool,
  liveKit: LiveKit,
  actor: Actor,
  input: { groupId: string; mode: 'audio' | 'video'; key: string; requestId: string },
) {
  const { groupId, mode, key, requestId } = input;

  return transaction(pool, async db => {
    const retry = await receipt(db, actor.userId, 'start', key, [groupId, mode]);

    if (retry.callId) {
      const call = (await db.query<CallRow>('SELECT * FROM calls WHERE id=$1', [retry.callId])).rows[0];

      return callView(db, call, actor.userId);
    }

    const { rows: [policy] } = await db.query(
      'SELECT settings FROM call_effective_policy($1,$2)',
      [actor.member.region, actor.member.organizationId ?? null],
    );

    if (!policy.settings.enabled) return fail(403, 'CALLS_DISABLED');

    // Lock order is always retry key, then group, so two starts cannot deadlock.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['calls:group:' + groupId]);
    const live = (await db.query<CallRow & { expired: boolean }>(
      `SELECT *,expires_at<=now() AS expired FROM calls WHERE group_id=$1 AND status<>'ended' FOR UPDATE`,
      [groupId],
    )).rows[0];

    if (live && !live.expired) return fail(409, 'CALL_ALREADY_ACTIVE');

    // An expired call the sweeper has not reached yet must not block a new one.
    // Its room stays marked as not deleted, so the sweeper removes it.
    if (live) await endInTransaction(db, live, 'expired', requestId);

    const call = (await db.query<CallRow>(
      `INSERT INTO calls(id,group_id,region,organization_id,mode,status,started_by,max_participants,expires_at)
       VALUES($1,$2,$3,$4,$5,'ringing',$6,$7,now()+make_interval(secs=>$8)) RETURNING *`,
      [
        randomUUID(),
        groupId,
        actor.member.region,
        actor.member.organizationId ?? null,
        mode,
        actor.userId,
        policy.settings.callMaxParticipants,
        policy.settings.callMaxSeconds,
      ],
    )).rows[0];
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
```

Why the room is created before `COMMIT`:

| What fails | Result |
| --- | --- |
| `createRoom` | rollback: no call, no event, client gets 503 and may retry |
| `COMMIT` after the room exists | an empty room remains; LiveKit closes it after 90 s |

The other order (commit, then create) could leave a "live" call with no room,
which would block the whole group.

Ten people pressing start together: the group lock lets them through one at a
time. The first inserts; the other nine see a live call and get 409.

A call past `expires_at` may stay "live" for a few seconds until the sweeper
runs. `start` ends it itself (reason `expired`, one `call.ended`) and continues,
so nobody is blocked. Its room is left for the sweeper to delete.

## Join

```ts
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
    const call = await lockCall(db, groupId, callId);

    if (call.status === 'ended' || call.expires_at.getTime() <= Date.now()) {
      return fail(409, 'CALL_ENDED');
    }

    const { rows: [present] } = await db.query(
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
    await db.query('DELETE FROM call_declines WHERE call_id=$1 AND user_id=$2', [callId, actor.userId]);
    // Tells this person's other devices to stop ringing.
    if (!present.mine) await queueEvent(db, 'call.changed', call, requestId);

    await retry.save(callId);
  });

  // Signed after COMMIT, so anyone holding a token is already recorded as joined.
  return liveKit.grant(actor.userId, callId);
}
```

`FOR UPDATE` locks the call row until commit. Without it, two people could both
count "7 of 8" and both get in. With it, the second waits and counts "8 of 8".

`ON CONFLICT ... DO UPDATE` means: insert, or if this user already has a row,
reopen it (rejoin). `count(*) FILTER (WHERE ...)` counts only matching rows.

Declines and `call.changed` are explained in [Ringing](09-ringing-and-decline.md).

Previous: [Database](02-database.md) · [Index](README.md) · Next: [Tokens](04-tokens-and-security.md)
