# 05. Create and vote in group polls

Previous: [Try the screens](04-acceptance.md) · [Index](README.md)

CU-074 adds poll APIs to Events. [CU-075](06-poll-closing.md) finalizes polls and sends live invalidations.
CU-123 will add the poll screens. The API reports an expired deadline today.
It does not choose a winner or send a notification.

The approved next behavior is recorded in
[Nandha's demo decisions](../../docs%20v2/team-tasks/approved-demo-decisions.md).
CU-075 must retain ties without choosing a tied winner, close zero-vote polls
without a winner, and keep results final. Inbox delivery waits for Pavi's
member-list RPC; closing and live updates are the first implementation step.

## Before and after

| Before | After |
| --- | --- |
| Events served scheduled events and RSVP | Events also serves group polls on port 8110 |
| No poll tables or messages existed | Migration 002 adds polls, options, votes, receipts and an outbox |
| Group feed listened to other producers | Poll messages trigger the existing snapshot invalidation |

The path is member → gateway → Events → Identity session verification and Groups
membership check → Events PostgreSQL → publisher → Valkey → Realtime.
The browser or app can fetch fresh counts after a snapshot invalidation.
The existing event and RSVP APIs continue to use their original tables.

## Input and authorization

The [poll routes](../../services/events/src/poll-routes.ts) use the same
authorization function as [Events routes](../../services/events/src/routes.ts).
The verified token supplies the user ID. The function asks Groups whether
the member is still active and the group feature is available. Every request
repeats this check, including retries. An absent feature decision fails closed.

```ts
const question = input.question.trim();
const options = input.options.map(option => option.trim());
const normalized = options.map(option => option.normalize('NFKC').toLowerCase());
if (!question || question.includes('\0') || options.some(option => !option || option.includes('\0')) ||
    new Set(normalized).size !== options.length) throw Error('invalid_input');
```

AJV first checks the request against the OpenAPI schema. `map` makes a new
array by applying a function to each element. `trim` removes surrounding
spaces. Unicode normalization and lowercasing let the Set detect duplicate
labels such as Park and ＰＡＲＫ. The original trimmed spelling is displayed.
The zero character is rejected because PostgreSQL text cannot store it.

POST `/v1/groups/{groupId}/polls` with a fresh Idempotency-Key and
`{"question":"Where?","options":["Park","Cafe"],"closesAt":"2099-01-01T00:00:00.000Z"}`.
Use the returned option ID for PUT
`/v1/groups/{groupId}/polls/{pollId}/vote` with `{"optionId":"<UUID>"}`.
Use a new key for a new vote. Reuse the original key and body to retry.
GET the collection or its poll ID to read results. A list cursor is opaque and
belongs to its group. Limit defaults to 25 and allows 1–100.

## Lock and change a vote

From [polls.ts](../../services/events/src/polls.ts):

```ts
const locked = await client.query('SELECT id FROM group_polls WHERE group_id=$1 AND id=$2 FOR UPDATE', [groupId, pollId]);
if (!locked.rowCount) throw new Error('poll_not_found');
const status = await client.query<{ expired: boolean }>(
  'SELECT closes_at<=clock_timestamp() OR closed_at IS NOT NULL AS expired FROM group_polls WHERE id=$1', [pollId],
);
if (status.rows[0].expired) throw new Error('poll_expired');
```

The numbered SQL values are parameters. They keep input separate from SQL
commands. `FOR UPDATE` locks this poll row until the transaction finishes.
Another vote waits for the lock. The next query reads the database wall clock
after the wait, so a vote that waited past the deadline is rejected.
The type argument describes the row returned by the query.

```ts
const changed = await client.query(
  `INSERT INTO group_poll_votes(poll_id,user_id,option_id) VALUES($1,$2,$3)
   ON CONFLICT(poll_id,user_id) DO UPDATE SET option_id=EXCLUDED.option_id,updated_at=clock_timestamp()
   WHERE group_poll_votes.option_id<>EXCLUDED.option_id RETURNING poll_id`, [pollId, userId, optionId],
);
if (changed.rowCount) await queue(client, 'poll.vote.changed', groupId, pollId);
```

The primary key allows one row per poll and user. Changing the option updates
that row. Choosing the same option again leaves it unchanged, so no new event
is queued. The option must belong to this poll. The response query reads option
counts and the caller's choice in one database statement. Other voters' IDs
never appear in the response.

The write wrapper takes a transaction-level advisory lock for the user and
key. It compares a hash of the operation and input with any saved receipt.
A matching retry returns the original response without changing a later vote.
A different request with the same key returns 409. The receipt, vote and
outbox entry commit together. A failure rolls them back together.

## Publication and pagination

The outbox stores an event UUID and safe group/poll IDs. The shared publisher
leases pending rows and retries failures with the same UUID. Realtime validates
the source and envelope before writing a snapshot invalidation. Its replay
store deduplicates repeated event IDs. Existing Events reminder and announcement
messages remain available to their own consumers.

Pages sort by the database creation time and ID. The cursor keeps microseconds
and the group ID, and the parser rejects malformed or foreign cursors.
Response timestamps use milliseconds for the public API.

## Verification

Run `pnpm exec vitest run tests/polls-routes.test.ts tests/polls-member-auth.test.ts tests/polls-group-feed.test.ts`
for HTTP validation, signed-token/session checks and projection tests. The route
validation test uses a synthetic member and mocked storage. The member-auth
test uses real signed tokens and a local mTLS Identity session fixture.

For database and transport checks, privately set EVENTS_TEST_URL to a disposable
PostgreSQL database with schema creation rights, EVENTS_DB_TEST to 1, and
POLL_EVENTS_VALKEY_URL to a disposable loopback Valkey database. Set
EVENTS_LOCAL_FIXTURE and REALTIME_LOCAL_FIXTURE to 1 and NODE_ENV to test for
the loopback fixture. Run
`pnpm exec vitest run services/events/src/polls.test.ts tests/polls-feed-integration.test.ts`.
The tests create random schemas and unique stream and replay keys and remove
them afterward. They exercise real locks, deadlines, rollback, publication
and replay deduplication. Without these settings the integration tests skip.

Verified on 24 December 2026 from release base `98ca352`:

- `pnpm check` passed lint, web/native TypeScript, 90 OpenAPI paths, 27 event
  examples, 547 tests and production builds. The default suite skipped 222
  opt-in infrastructure tests.
- The enabled Events and polls PostgreSQL suites passed 11 tests, including
  concurrent creation/voting, receipts, microsecond cursors, deadlines after
  lock waits and rollback on outbox failure.
- The new HTTP validation suite passed 15 tests. Three additional member-auth
  tests use real signed tokens and a local mTLS Identity session-status RPC;
  their repository and Groups decisions are explicit fixtures. The existing
  Events call-route regression suite also passed its 11 tests.
- The projection/transport run passed three tests, including the real
  PostgreSQL-to-Valkey/replay test for cache retry and duplicate publication.
- The Events Docker image built successfully. Its bundled publisher loaded
  the schema and safely rejected missing configuration. Final added gateway
  acceptance files passed lint and web/native TypeScript checks.

The opt-in local gateway flow is implemented in
[polls-live.ts](../../tests/acceptance/polls-live.ts). It provisions synthetic
accounts through the local providers and tests APISIX, real sessions, group
membership, poll retries, vote replacement, counts, pagination and revoked
membership. Run it after the local stack images are available:

```powershell
$env:CU074_ACCEPTANCE = '1'
$env:NODE_ENV = 'test'
pnpm local:up
Remove-Item Env:CU074_ACCEPTANCE, Env:NODE_ENV
```

The gateway acceptance passed on 24 December 2026 after the pinned LiveKit
`v1.9.1` and Valkey images downloaded successfully. A fresh PostgreSQL startup
interrupted the initial bootstrap connection; rerunning after its startup
completed passed the full journey. The successful run used real APISIX,
Identity sessions, Groups membership, Events routes and PostgreSQL with
synthetic accounts and local certificates. It verified create/vote retries,
replacement, totals, pagination, invalid inputs and revoked-member denial.
The acceptance runner closed its servers afterward. Staging and device
acceptance remain separate. Existing Events acceptance still checks its four
event paths separately from the three new poll paths in Swagger.

Use `pnpm contracts` to validate the shared contract. Run `pnpm local:up` with
Docker for the local gateway and Events Swagger. Poll screens remain a future task. For deployment and publisher commands see
[Events service](../../services/events/README.md).

Exercise: after a member changes from Park to Cafe, explain why the total
number of voters stays the same and why a retry of the old key cannot undo it.

Next: [Close polls and update live views](06-poll-closing.md).
