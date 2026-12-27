# 06. Close polls and update live views

Previous: [Create and vote](05-polls.md) · [Index](README.md) · Next: [Poll screens](07-poll-screens.md)

CU-075 adds final poll results, live updates and in-app inbox notifications.
The approved rules are in
[the decision record](../../docs%20v2/team-tasks/approved-demo-decisions.md).
Web/mobile poll screens are covered in [lesson 07](07-poll-screens.md), and
inbox fan-out is covered in
[Notifications lesson 05](../notifications/05-poll-inbox.md).

## Before and after

| Before | After |
| --- | --- |
| The deadline made a poll read as expired | A worker freezes its final result |
| Members could vote until the deadline | The creator or owner can also close early |
| Create and vote invalidated live views | Closure also invalidates the group snapshot |

The member sends POST `/v1/groups/{groupId}/polls/{pollId}/close` with an
Idempotency-Key of 16–512 characters and no body. GET returns the same final
counts and result. The response includes closedAt, result, winnerOptionId and
tiedOptionIds. A unique highest nonzero count wins. A tie lists all leaders.
Zero votes has no winner. Votes from former members remain counted.

## Authorization and retries

From [polls.ts](../../services/events/src/polls.ts)

```ts
close(groupId: string, pollId: string, userId: string, role: string, key: string): Promise<Poll> {
  return this.write(userId, key, ['close', groupId, pollId], async client => {
    await closeLocked(client, groupId, pollId, userId);
    return read(client, groupId, pollId, userId);
  }, async client => {
    const poll = await lockPoll(client, groupId, pollId);
    if (role !== 'owner' && poll.creator_id !== userId) throw Error('denied');
  });
}
```

A TypeScript type after a parameter describes the expected value. The return
type Promise<Poll> means the database operation will eventually return a poll.
The two `async client =>` functions are callbacks. The write wrapper first
runs the authorization callback under the row lock, then checks the receipt.
The verified session supplies userId and Groups supplies the current role.
An inactive member is denied before this function. An active creator or owner
can close even when the group is below its minimum size. Other poll operations
still require group features to be available. A former owner cannot replay a
receipt unless they are also the creator and remain active.

## Freeze the result

From [poll-closing.ts](../../services/events/src/poll-closing.ts)

```ts
const highest = Math.max(0, ...options.map(option => option.votes));
const leaders = highest ? options.filter(option => option.votes === highest).map(option => option.id) : [];
const result: PollResult = !highest ? 'no_votes' : leaders.length === 1 ? 'winner' : 'tie';
const winnerOptionId = result === 'winner' ? leaders[0] : null;
const tiedOptionIds = result === 'tie' ? leaders : [];
```

The spread syntax `...` passes the counts individually to Math.max. The
conditional operator chooses between two values. For counts 2 and 2, leaders
contains both IDs and the winner is null. For counts 0 and 0, leaders is empty.
The options and counts are stored as JSON in the same transaction as the
closure. Later reads use that snapshot even if vote rows are removed.

The [migration](../../services/events/migrations/003_poll_closing.sql) adds
the snapshot and a single deployment timestamp.

```sql
CREATE TABLE poll_closure_deployment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  cutoff timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO poll_closure_deployment(singleton) VALUES(true);
```

The primary key and check allow only one true row. PostgreSQL supplies its
clock time during migration. Deadlines strictly before this timestamp close
silently, including after a restart. A deadline equal to the cutoff is eligible
for an event. Existing polls with future deadlines close normally.

## Automatic closure and live updates

From [poll-closing.ts](../../services/events/src/poll-closing.ts)

```ts
const due = await client.query<{ id: string; group_id: string }>(`
  SELECT id,group_id FROM group_polls
  WHERE closed_at IS NULL AND closes_at<=clock_timestamp()
  ORDER BY closes_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
```

The worker locks one due poll per transaction. SKIP LOCKED lets another worker
or a manual request finish its own poll. Voting takes the same lock and checks
the database clock after acquiring it. A closed poll rejects new votes. The
closure and its outbox event commit together. A manual close records closedBy
as the caller, while an automatic close records null. Repeating a close
returns the saved result and creates no second event.

The publisher sends poll.closed to Valkey. Realtime validates the envelope and
stores a deduplicated snapshot invalidation. Clients can fetch the authorized
poll again. The standalone Notifications poll inbox worker consumes the same
event through a dedicated Valkey consumer group (`notifications-poll-inbox-v1`),
resolves current active members through Pavi's authenticated mTLS RPC with
`include_forming: true`, excludes `closedBy` on manual close and members who
muted the circle, and stores one inbox row per recipient atomically. See
[Notifications lesson 05](../notifications/05-poll-inbox.md) for details.
There is no tie selection, reopening, email or push delivery.

## Run and verify

Apply Events migrations in order. The local launcher applies them automatically.
Run `pnpm events:close` with the private Events environment configured.
Run `pnpm events:publish` and `pnpm realtime:groups` for live updates.
In the Events container use `node closure-worker.mjs` and
`node producer-worker.mjs events` with the matching environment.

Run `pnpm exec vitest run services/events/src/polls.test.ts tests/polls-member-auth.test.ts tests/polls-feed-integration.test.ts`.
Database and Valkey tests require the disposable fixtures described in
[lesson 05](05-polls.md#verification). They cover lock ordering, receipt
authorization, immutable counts, legacy suppression and replay deduplication.
See [Events service](../../services/events/README.md) for operations.

### Local verification recorded for this branch

On `feat/cu-075-poll-closing`, based on release `61467e3`, verification passed:

- Focused PostgreSQL, Valkey, authorization and feed checks: 36 tests passed.
  The PostgreSQL suite also passed all 13 tests after making its deployment
  cutoff fixtures deterministic.
- `pnpm check`: 592 tests passed, 231 skipped; lint, TypeScript, contracts
  (91 paths and 28 event examples) and application builds passed.
- Events Docker image built, and its closure worker loaded and rejected
  missing configuration safely.
- Real local gateway acceptance passed with synthetic accounts. It exercised
  authorized/idempotent close, denied callers, votes by a departed member,
  frozen winner/tie/no-votes results, automatic closure, silent legacy polls,
  permission rechecks and an actual Realtime snapshot update.

To run this gateway scenario with the disposable local environment, set
`CU075_ACCEPTANCE=1` and `NODE_ENV=test`, then run `pnpm local:up`.
The acceptance helper is
[poll-closing-live.ts](../../tests/acceptance/poll-closing-live.ts).

These results cover local closing and live updates. Inbox recipients,
deduplication and notification links still require Pavi's member-list RPC
and a later Notifications integration. The skipped tests, staging and real
phone acceptance are not claimed as passing. S3 remains on hold.

Exercise: for counts 3, 3 and 1, identify the tied IDs and explain why a
manual closer cannot choose one.
