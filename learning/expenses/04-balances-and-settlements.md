# 04 · Balances and settlements

[Previous](03-balance-engine.md) · [Contents](README.md) · [Next](05-group-currency-integration.md)

## Before and after

Expense creation saved the expense and its shares. The balance engine could
calculate nets from supplied values. The API now reads a consistent group
ledger, records a pending payment, and lets its recipient confirm receipt.
Only a confirmed payment changes the balance. Pending payments can also be
cancelled by their payer or rejected by their recipient. A current creditor
can record money already received from a departed debtor, and a departed
named recipient can confirm a payment using the group and policy snapshot
saved when it was created. See
[settlements.ts](../../services/expenses/src/settlements.ts) and
[the migration](../../services/expenses/migrations/002_settlements.sql).

## Read balances

The GET route verifies the caller and current group access, then passes the
authoritative currency to `getBalances`. A group without a ledger returns
empty arrays in that currency. The ledger currency must match the current
currency. Historical participants remain in the calculation after leaving.

```ts
await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
await assertEnabled(client);
```

A transaction groups queries on one connection. Repeatable read lets each
query see the same committed snapshot. The service loads expenses, joins
their shares, and loads confirmed settlements. It maps SQL column names into
the engine's TypeScript fields before calling `calculateBalances`. A
malformed ledger or an out-of-range net produces a generic unavailable
response. The catch block rolls back and releases the connection in
`finally`.

## Record a payment

POST `/v1/groups/:groupId/settlements` accepts a recipient and a positive
minor-unit string. The sender comes from the verified identity. Both people
must currently have group access and the same currency. A person cannot pay
themselves. The idempotency key identifies one request by this caller in
this group.

```ts
const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
await client.query('BEGIN');
await assertEnabled(client);
await lockLedger(client, groupId, currency);
```

The fingerprint is a digest of the normalized input. The ledger lock
serializes writes in the group, including expense creation. The service
looks up the key under that lock. Matching input returns the stored payment,
even if it has since been confirmed. Changed input returns 409. A new
payment is stored as pending and returns 201. No balance changes yet.
The API records payments as reported and can represent an overpayment.

## Confirm receipt

POST `/v1/groups/:groupId/settlements/:settlementId/confirm` takes no body.
The current caller must still have access. The saved recipient alone may
confirm, and the original sender need not still belong to the group.

```ts
const { rows: [row] } = await client.query<SettlementRow>(
  'SELECT * FROM expense_settlements WHERE group_id=$1 AND id=$2 FOR UPDATE',
  [groupId, settlementId],
);
if (!row) throw new ExpenseError(404, 'SETTLEMENT_NOT_FOUND');
if (row.to_user_id !== actorId) throw new ExpenseError(403, 'SETTLEMENT_ACCESS_DENIED');
```

The transaction takes the policy share lock, group ledger update lock, then
the settlement update lock. The SQL placeholders carry values separately
from the query text. The generic `query<SettlementRow>` describes the row
shape to TypeScript. It does not validate database values at runtime.

A confirmation receipt binds the recipient's key to the settlement ID.
Reusing that key for a different settlement returns 409. A confirmed row
returns 200 on retries, including retries with a new key. The first
confirmation updates the row and inserts one `settlement.confirmed` event
in the outbox before commit. If the insert fails, the status and receipt
roll back together. Concurrent confirmations wait for the ledger lock and
then see the confirmed row. The [expense publisher](07-event-publisher.md)
delivers the stored event to Valkey. Realtime consumption remains separate.

## Trace the signs

Suppose A pays 1000 minor units for A and B equally. A has +500 and B has
-500. B records a payment of 500 to A. The pending payment leaves both
balances unchanged. A confirms receipt and both nets become zero. A
confirmed payment of 600 would instead leave B +100 and A -100.

## Departed members and payment closure

The current-member check still protects new payments. When the other person
has left, the active creditor can record a payment they already received.
`receiveSettlement` checks the amount while holding the group ledger lock,
then stores the row as confirmed. This path does not claim the departed
person made a new request. It records the active member's report of money
already received and includes that fact in the audit event.

```ts
const row = await receiveSettlement(pool, {
  groupId,
  actorId,
  key,
  input,
  currency: actor.currency,
  policyContext: actor,
  requestId: request.id,
});
```

For a normal pending payment, the payer can cancel and the named recipient
can reject. Both routes require the caller to be a current member. The
transaction updates status and writes `settlement.cancelled` to the outbox
together, so a failed event insert cannot leave a half-closed payment.
Repeating the same close action returns success without another event;
trying the opposite action after closure returns conflict.

The ledger counts only confirmed payments. A cancelled or rejected row stays
in payment history but no longer affects the net balance or locks an older
expense. Expense edit/delete checks therefore treat only pending and
confirmed settlements as active locks.

## Verify and extend

The database tests use isolated schemas in a disposable PostgreSQL database.
Run `pnpm expenses:test` with `EXPENSES_TEST_URL` configured. Without a
database URL the database suites are skipped. The tests cover concurrent
retries, changed keys, denied access, currency and policy changes, departed
senders, and rollback after an outbox failure. The authentication test also
uses signed tokens and a local mTLS session-status service. Groups membership
and currency are supplied by a test seam there.

The merged Groups currency response is exercised locally in
[lesson 05](05-group-currency-integration.md).
Policy administration is covered in [lesson 08](08-policy-administration.md),
and browser screens in [lesson 06](06-expense-screens.md). Publisher deployment
and live gateway/phone acceptance remain separate checkpoints. Local publication
is covered in [lesson 07](07-event-publisher.md). The migration adds tables without rewriting
existing expenses. Run migrations before deploying this version.

## Historical verification and current handoff

Verified locally on 23 December 2026 in
`feat/expense-apis-and-settlements`, based on release commit `826c12c`.
The branch consolidates the CU-050 foundation, balance engine and settlement
work. Their original worktrees remain preserved snapshots; use the combined
backend PR instead of publishing overlapping PRs.

All 31 focused expense checks passed: 5 allocation, 9 balance-engine,
8 expense database/API, 6 settlement database/API and 3 authentication tests.
The last group verifies actual signed tokens through the shared verifier and
a local mTLS session-status server. Session decisions and Groups membership
are explicit fixtures, so these results do not claim deployed Identity or
Groups integration.

`pnpm check` passed under Node 24.22.3: lint, server/mobile types, contracts,
363 tests and server/web/admin builds passed. Another 112 tests were skipped
because their opt-in integration dependencies were not configured. The
Expenses PostgreSQL suites were enabled against a disposable database.
Set `OPENSSL_BIN` to the local installed OpenSSL executable for the existing
TLS tests. The initial unrestricted test run exhausted local memory; the
latest successful run used these temporary environment settings without
changing the project's test configuration:

```powershell
$env:VITEST_MAX_FORKS = '1'
$env:VITEST_MIN_FORKS = '1'
$env:VITEST_MAX_THREADS = '1'
$env:VITEST_MIN_THREADS = '1'
pnpm check
```

The final Expenses Docker image built successfully with
`docker build -f services/expenses/Dockerfile -t circleup-expenses:cu-051-local .`.
Its bundled `node migrate.mjs` command completed against disposable PostgreSQL,
proving that both migrations were included and could run in the image.
The diff review found no outstanding issue in this increment.
Mohan authorized committing and publishing this combined backend. Teammate
review, hosted CI, merge and live currency acceptance were separate gates at
that checkpoint. The current increment's verification is recorded below.
The ten PR metadata cases also passed, including current CU tracker IDs,
legacy IDs and malformed-ID rejection. The latest full check log is saved
locally under `.tmp/expense-final-check.log`.

```text
Task ID: CU-050 / CU-051 / CU-054 backend increment
G Status: Partially implemented
J Blocker: Deployed currency and browser/phone acceptance remain pending.
O Completed work: Expense persistence and APIs, balances, pending settlements, recipient confirmation, repeat-safe transactions, outbox persistence, auth/DB/concurrency checks and learning guides.
P Remaining work: Deployed currency and gateway acceptance, screens, policy administration, outbox publication, teammate review, CI and merge.
Q Evidence: 23 Dec 2026; 31 focused tests; pnpm check passed (363 passed, 112 skipped); Docker build and bundled migration passed; git diff --check passed. Base 826c12c; branch feat/expense-apis-and-settlements; implementation SHA is recorded in the PR.
```

The split, departed-member and close-payment increment was verified on
28–29 December 2026. After focused review corrections, all 28 final PostgreSQL
behavior tests passed, and 45 UI/balance/live-feed checks passed. The isolated
full suite passed 897 tests with 438 opt-in integration cases skipped.
TypeScript, lint, contracts and both builds passed. Pavi/Mohan browser contexts
and real local HTTP calls verified editing, closing payments, race behavior,
departed debtors/creditors and receiver-only confirmation. See
[lesson 09](09-edit-delete.md) for the precise acceptance scope. Physical-phone
acceptance remains unverified. Migrations `006` and `007` ran in isolated schemas.

[Previous](03-balance-engine.md) · [Contents](README.md) · [Next](05-group-currency-integration.md)
