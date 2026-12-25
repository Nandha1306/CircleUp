# 13. One-to-one calls inside a circle

Previous: [Mobile call screen](12-mobile-calls.md) · [Index](README.md)

## Before and after

| Before | After |
| --- | --- |
| Starting a call always rang the whole circle | Optional `calleeId` calls one other member of the same circle |
| Every circle member could see and join the live call | Only `started_by` and `callee_id` can see, join, decline, leave or end a one-to-one call |
| Declining silenced only your own devices | Declining a one-to-one call ends it immediately with `end_reason = 'declined'` |
| Leaving ended a call only when the room became empty | Leaving a one-to-one call ends it for both people (`ended_by_user`) |
| Losing the start race always auto-joined the live call | Auto-join happens only when both the request and the live call are group calls |
| Participant cap always came from policy | One-to-one calls always store `max_participants = 2` |

The partial unique index `calls_one_live_per_group` is unchanged: a circle still
has at most one live call at a time (either a group call or a one-to-one call).

## Database change

Migration [005_direct_calls.sql](../../../services/calls/migrations/005_direct_calls.sql)
adds one column:

```sql
-- Null means a group call; a user id marks a one-to-one call to that member.
ALTER TABLE calls ADD COLUMN callee_id uuid CHECK (callee_id IS NULL OR callee_id <> started_by);
```

`uuid` stores a member id, and `CHECK (...)` tells PostgreSQL to refuse any row
where someone tries to call themselves. Leaving `callee_id` empty (`NULL`) keeps
every old row and every new group call unchanged.

Readiness in [routes.ts](../../../services/calls/src/routes.ts) also runs
`SELECT callee_id FROM calls LIMIT 0`, so the service will not report ready
until migration `005` has been applied.

## Server rules

### Request checks in `routes.ts`

`POST /v1/groups/:groupId/calls` allows only `mode` and optional `calleeId`:

```ts
if (body.calleeId !== undefined) {
  if (typeof body.calleeId !== 'string' || !uuid.test(body.calleeId)) {
    return fail(400, 'INVALID_REQUEST');
  }

  calleeId = body.calleeId.toLowerCase();

  if (calleeId === actor.userId.toLowerCase()) {
    return fail(400, 'INVALID_REQUEST');
  }

  const target = await membership.check(groupId, calleeId);

  if (!target.active) return fail(404, 'UNKNOWN_MEMBER');
}
```

- **Unknown keys, bad UUID, or calling yourself:** `400 INVALID_REQUEST`. IDs
  are lower-cased before comparison so uppercase and lowercase UUIDs behave the
  same.
- **`membership.check(groupId, calleeId)`:** runs before `startCall`. If the
  person is not an active member, Calls returns `404 UNKNOWN_MEMBER`. If Groups
  is down, the `503` error passes straight through to the error handler.

### Privacy helper and response shape in `calls.ts`

```ts
function canAccess(call: CallRow, userId: string): boolean {
  const actor = userId.toLowerCase();

  return !call.callee_id || call.started_by === actor || call.callee_id === actor;
}
```

A group call (`callee_id` is `null`) is open to every active member. A
one-to-one call is open only to `started_by` and `callee_id`.

`callView` spreads `calleeId` into the JSON only when `call.callee_id` is set,
so group call responses keep their exact old shape.

### Why `max_participants` is `2`

```ts
calleeId ? 2 : policy.settings.callMaxParticipants,
```

Setting `max_participants` to `2` enforces the rule at the database and LiveKit
room level. Even if policy allows 8 people in a group call, the room itself is
capped at 2 for a one-to-one call.

### Retry keys, conflicts and `activeCall`

```ts
const payload = calleeId ? [groupId, mode, calleeId] : [groupId, mode];
```

- Group calls keep `[groupId, mode]` so existing retry keys still match.
- One-to-one calls hash `[groupId, mode, calleeId]`, so reusing the same key
  with a different callee returns `409 IDEMPOTENCY_CONFLICT`.

When another live call blocks a start:

```ts
if (live && !live.expired) {
  return fail(409, canAccess(live, actor.userId) ? 'CALL_ALREADY_ACTIVE' : 'CIRCLE_BUSY');
}
```

- A third member (including the circle owner if they are not one of the two)
  gets `409 CIRCLE_BUSY`.
- Anyone who can access the live call still gets `409 CALL_ALREADY_ACTIVE`.
- In [control.ts](../../../services/calls/src/control.ts), `rpcError` maps both
  codes to gRPC `ALREADY_EXISTS`. In Events,
  [calls.ts](../../../services/events/src/calls.ts) turns `ALREADY_EXISTS` into
  `call_already_active` and [routes.ts](../../../services/events/src/routes.ts)
  returns `409 CALL_ALREADY_ACTIVE`.

`activeCall` filters in SQL and casts both parameters to `uuid`:

```sql
SELECT * FROM calls
WHERE group_id=$1::uuid AND status<>'ended' AND expires_at>now()
  AND (callee_id IS NULL OR started_by=$2::uuid OR callee_id=$2::uuid)
```

PostgreSQL receives the exact parameter type (`::uuid`) even though `$2` is
used twice. Anyone outside the pair gets `404 NO_ACTIVE_CALL`.

### Why outsiders get `404` instead of `403`

`lockCall` takes `userId` and returns `404 UNKNOWN_CALL` when `!canAccess(call, userId)`.
That single check protects `join`, `decline`, `leave` and `end`, including from
the circle owner.

Returning `403 Forbidden` would confirm that a call with that ID exists in the
circle. Returning `404` gives outsiders the same answer as a call ID that never
existed.

### Decline, leave and end

- **Decline:** saves the row in `call_declines` (still refusing `409 ALREADY_IN_CALL`
  if the person is already joined). For a one-to-one call, it calls
  `endInTransaction(db, call, 'declined', input.requestId)` and deletes the
  LiveKit room outside the transaction. It queues only `call.ended`, not
  `call.changed`.
- **Leave:** when the person was present, a one-to-one call ends for both
  people with `'ended_by_user'`. Group calls keep `endIfEmpty`.
- **End:** either of the two people in a one-to-one call may end it. Group
  calls still check `started_by` or owner role (`2`).

## Concrete trace: Ana calls Ben, Chen is in the same circle

1. Ana sends `POST /v1/groups/{g}/calls` with `{ mode: 'audio', calleeId: ben }`.
   `routes.ts` checks the body, confirms Ben is active in `{g}`, and `startCall`
   inserts a row with `callee_id = ben` and `max_participants = 2`.
2. Chen calls `GET /v1/groups/{g}/calls/active`. The SQL filter excludes the
   row, so Chen gets `404 NO_ACTIVE_CALL`.
3. If Chen guesses the call ID and tries `join`, `decline`, `leave` or `end`,
   `lockCall` returns `404 UNKNOWN_CALL`.
4. If Chen tries to start a call (even as circle owner), `startCall` sees the
   live call, `canAccess` is `false`, and Chen gets `409 CIRCLE_BUSY`.
5. Ana joins, then Ben joins. When the second participant joins, the call
   status becomes `active`.
6. If Ben hangs up (`DELETE .../participation`), the call ends for both with
   `end_reason = 'ended_by_user'` and its LiveKit room is deleted.
7. If Ben had declined instead of joining, the decline row would be saved, the
   call would end with `end_reason = 'declined'`, and only one `call.ended`
   event would be queued.

## Client privacy rule and screens

In [controller.ts](../../../packages/calls-ui/controller.ts):

```ts
// Never open the microphone into a different kind of call than the user asked for.
if (alreadyActive && (calleeId !== undefined || call.calleeId !== undefined)) {
  this.set({ busy: false, phase: 'idle', call, notice: 'busy' });
  return;
}
```

### Why the client must not auto-join

When a group start loses a race to another group start, auto-joining is what
the user wanted. When a one-to-one start hits a live group call—or a group
start hits a live one-to-one call—auto-joining would open the microphone to the
wrong people. Instead, the controller stays `idle`, stores the live call so the
user can see it, and shows notice `'busy'`.

### New notices and labels

- `messages.ts` adds `busy` and `member_gone`.
- Web [Calls.tsx](../../../packages/calls-ui/Calls.tsx) shows a labelled
  `<select>` ("Call one person") plus "Audio call" and "Video call" buttons
  when idle with no call and at least one other member. If the chosen member
  leaves `members`, they are treated as not chosen.
- Web [IncomingCalls.tsx](../../../packages/calls-ui/IncomingCalls.tsx) shows
  `<circle name>: a member is calling only you (audio)` or `(video)` when
  `calleeId` is set.
- Mobile [GroupCalls.tsx](../../../apps/mobile/features/calls/GroupCalls.tsx)
  uses existing `Button` and `Line` controls: "Call one person" opens a list of
  other members, then shows "Audio call <name>", "Video call <name>" and "Back".
- In a one-to-one call, both screens show "Incoming one-to-one call…",
  "Ringing <name>…", and "Hang up", and hide "End for everyone". Web also hides
  the declined count.

## Contract

[openapi.json](../../../docs%20v2/openapi.json) adds optional `calleeId`
(`format: uuid`) to `CallInput` and `Call` (not in `required`) and updates the
`startCall` summary to `Start and ring a group or one-to-one call`.

## Limits and planned extension

- **One live call per circle:** `calls_one_live_per_group` prevents a second
  call (group or one-to-one) while any call is live in that circle.
- **Busy signal:** other members can notice the circle is busy (`CIRCLE_BUSY`)
  when they try to start a call.
- **Live updates carry only the call id:** clients learn details by asking
  `GET .../active` (which still hides one-to-one calls from everyone else).
- **Lost connection:** if one person's connection drops, the other person stays
  in the call until they hang up or the time limit expires.

**Planned extension:** replace `calls_one_live_per_group` with separate rules
for group calls and per-pair one-to-one calls once products require
simultaneous calls inside the same circle.

## Verified so far

On 25 Dec 2026, [calls-db.test.ts](../../../tests/calls-db.test.ts) passed the
privacy, decline and hang-up rules on PostgreSQL. The one-to-one part of
[calls-web.test.ts](../../../tests/calls-web.test.ts) passed with two Chrome
windows, a real LiveKit server and fake microphones: only the chosen person
rang, audio arrived on both sides, and hanging up ended the call for both.
One-to-one calls have not been tried on a phone.

## Exercise

Trace what happens if Ana starts a one-to-one call to Ben, then Ana tries to
start a group call in the same circle before Ben answers:

1. Which HTTP status and code does the Calls server return?
2. Does `CallController.start('audio')` auto-join Ana's one-to-one call?
3. What `phase` and `notice` does the controller end up in?

## Interview questions

1. Why does a third member receive `404` on `join`/`end` of a one-to-one call,
   even though they are an active member (or owner) of the circle?
2. Why does the client refuse to auto-join on `409 CALL_ALREADY_ACTIVE` unless
   both the request and the live call are group calls?
