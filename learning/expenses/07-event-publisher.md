# 07 — Expense event publisher

[Previous](06-expense-screens.md) · [Index](README.md) · [Next](08-policy-administration.md)

## Before and after

Expense creation and settlement confirmation already save an event in
`expense_event_outbox` in the same transaction as the business change.
Previously the rows remained in PostgreSQL. The publisher now reads those rows
and sends their stored bodies to `expenses.events` in Valkey. Creating a
pending settlement produces no event.

## Follow a row

The [producer](../../packages/events/producer.ts) maps each source to its
owner's table. This TypeScript union lists the allowed source strings.

```ts
export type Producer = 'groups' | 'location' | 'calls' | 'expenses';
```

The worker constructs `new ProducerOutbox(pool, source)`. With
`source = 'expenses'`, its table is `expense_event_outbox`. The pool uses
only the Expenses database. The shared migration runner excludes expenses
because Expenses uses its own filename-based migration ledger.

The claim query selects at most ten due rows and sets a token and a
60-second lease.

```ts
WITH due AS (SELECT id FROM ${table} WHERE published_at IS NULL AND next_attempt_at<=now()
 AND (lease_until IS NULL OR lease_until<=now()) ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED)
UPDATE ${table} o SET lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1
FROM due WHERE o.id=due.id RETURNING o.id,o.payload
```

The SQL template inserts the table name from the fixed map. `$1` receives a
random UUID as a query parameter. Row locks end when the statement finishes,
so the network call can happen without holding them. Another worker skips
leased rows. After publishing, completion checks the token so an expired
worker cannot overwrite a newer claim. A failed publish releases the lease
and schedules another attempt five seconds later.

```ts
await publish(JSON.stringify(row.payload));
await this.pool.query(`UPDATE ${table} SET published_at=now(),lease_token=NULL,lease_until=NULL
  WHERE id=$1 AND lease_token=$2`, [row.id, token]);
```

`await` waits for each operation. `JSON.stringify` converts the stored object
to a string. If Valkey accepts the event and the process stops before the
update, a later worker can publish it again. Delivery is at least once.
Consumers should deduplicate using the event's stable `id`, since each
Valkey stream entry receives a different stream ID.

## Run it

Apply the existing Expenses migrations first. Set `EXPENSES_DATABASE_URL` to
the owner database and `EVENTS_VALKEY_URL` to the event broker in the ignored
local environment files. Use `rediss://` with certificate verification in
production. Set `EVENTS_CA_FILE` to a trusted CA file when needed. Plain
`redis://` is accepted only for explicitly enabled loopback fixtures with
`EVENTS_LOCAL_FIXTURE=1` outside production. Keep credentials out of logs
and source control.

```powershell
pnpm expenses:migrate
pnpm expenses:publish
```

The local launcher also runs the publisher. In the Expenses container,
override the default API command with `node producer-worker.mjs expenses`
and provide the same environment variables. The API remains
`node server.mjs`. The worker retries unavailable dependencies and shuts
down on termination signals. The image includes the event schema at
`docs v2/valkey-events.schema.json`, which the shared producer loads at startup.

Publishing confirms a stream entry was accepted. Realtime consumption and
delivery to a connected client require their own consumer and verification.
The focused integration test uses an isolated PostgreSQL schema and a
disposable Valkey fixture. It checks contract-safe metadata, retry, concurrent
claims, simulated lease expiry and duplicate publication, and CLI restart.

```powershell
pnpm exec vitest run tests/expense-events.test.ts
```

Set `EXPENSES_TEST_URL` and `EXPENSE_EVENTS_VALKEY_URL` to run the
infrastructure tests. For a plain loopback URL also set
`EVENTS_LOCAL_FIXTURE=1` and `NODE_ENV=test`. Without the URLs those tests are skipped. The CLI smoke
test writes temporary entries to `expenses.events` and removes its own
entries afterward. Use a disposable broker database.

Practice: if a worker publishes and stops before marking the row, which ID
should a consumer remember? Follow the event's `id` through the retry test.

## Verified locally

On 23 December 2026, branch `feat/expense-event-publisher`, based on release
`e76b07f`:

- All six tests in `tests/expense-events.test.ts` passed with real PostgreSQL
  and Valkey. They verify safe startup refusal and production TLS enforcement,
  committed business events and contract-safe metadata, disconnected transport
  recovery, concurrent bounded batches, simulated lease expiry with fenced
  completion, and delivery after an actual CLI process restart. Lease expiry is
  simulated by adjusting the fixture row; this is not a claim that a real
  deployment crash was tested.
- `pnpm check` passed: lint, root/mobile types, contracts, 402 tests and
  server/web/admin builds. Another 141 opt-in integration tests were skipped;
  they do not represent acceptance evidence. The expense publisher integration
  tests were enabled, not skipped. The existing LiveKit chunk-size warning
  remains non-blocking.
- `circleup-expenses:event-publisher` built successfully. A container with no
  network verified the flat API, migration and publisher files and event schema,
  then ran the bundled publisher and confirmed its safe invalid-argument exit.
- Actionlint accepted the changed CI workflow. Its dedicated event-delivery
  step provides an isolated Expenses database and Valkey database 5, so the
  real publisher integration tests will run in hosted CI after publication.

Hosted CI, peer review, production worker
deployment, production broker connectivity and Realtime consumption are not
claimed. The local launcher's wiring was type/lint checked; the complete local
app was not launched during this task.

Before publication, release `1c9ad6f` was integrated, including the expense
screens and call ringing. The full check passed again: 427 tests passed and
142 skipped, with lint, root/mobile types, contracts and all application builds
green. All six publisher checks were enabled against real PostgreSQL and
Valkey. The ten PR metadata validation cases also passed.
