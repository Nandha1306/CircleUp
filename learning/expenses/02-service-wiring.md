# 02 — Expenses service wiring

[Previous: expense creation](01-create-expenses.md) · [Index](README.md) · [Next](03-balance-engine.md)

## Before and after

Before CU-050, port 8108 existed only in the API contract. The executable
service inventory ended at Notifications. This increment adds Expenses to
the inventory, local launcher, private gateway composition and image-build
matrix. A generated route establishes routing configuration; it does not
establish working authorization, a deployment or feature acceptance.

## How a request reaches the service

The [service inventory](../../packages/service-inventory.json) contains:

```json
"expenses": 8108
```

This object maps a service name to its private HTTPS port. The
[gateway generator](../../scripts/gateway/setup.mjs) matches each operation's
`x-upstream-port` from OpenAPI to the inventory. It then creates the method
and path route. `/v1/groups/{groupId}/expenses` therefore reaches Expenses
rather than the broader Groups path. Expenses still authenticates the token
and checks membership itself; routing cannot grant access.

The [local launcher](../../scripts/local/app.mts) adds a separate
`circleup_expenses` database and migrates it before creating the API:

```ts
const expensePool = createExpensePool();
try { await migrateExpenses(expensePool); } finally { await expensePool.end(); }
const expenses = createService('expenses', expenseRoutes);
```

`await` waits for database work to finish. `finally` closes this temporary
migration pool even if migration fails. The registered API creates its own
pool, which closes with the service. This keeps Expenses storage separate
from Groups storage. The launcher gives the membership adapter the existing
Groups RPC address and client certificate directory.

Production uses the [Expenses Dockerfile](../../services/expenses/Dockerfile).
It bundles the API and migration command separately, copies migrations and
contracts, and runs as the non-root `node` user. The root .dockerignore includes the Expenses SQL migrations so Docker can copy them. Run `node migrate.mjs` as a
one-off deployment job before `node server.mjs`; API startup never silently
migrates a production database. Supply `EXPENSES_DATABASE_URL`, member
verification/session-status settings and workload TLS files through the
deployment environment, never source control. Use a Groups client
certificate authorized by the deployment and set `EXPENSES_GROUPS_TLS_DIR`
when that certificate lives outside `/run/tls`.

## Local commands and limits

Use Node 24 and `pnpm install --frozen-lockfile`. Put local configuration in
ignored `.env.expenses.local`, then use `pnpm expenses:migrate` and
`pnpm expenses:serve`. `pnpm local:up` provisions and wires Expenses with the
other local providers. `pnpm expenses:test` runs the focused test files;
database tests require a disposable `EXPENSES_TEST_URL` or `GROUPS_TEST_URL`.

The merged Groups membership response includes the stored currency.
Expenses requires a valid value and fails closed with
`GROUP_CURRENCY_UNAVAILABLE` when it is missing. Missing verification
configuration makes the service unavailable. The local integration in
[lesson 05](05-group-currency-integration.md) exercises the real Groups RPC
and signed-token verification.

CU-051 balances and settlements use these routes and migrations. Policy
administration is implemented in [lesson 08](08-policy-administration.md),
and CU-119 screens are covered in [lesson 06](06-expense-screens.md).
The [expense publisher](07-event-publisher.md) delivers outbox rows to Valkey.
Routing their contract paths does not establish browser or phone acceptance.

[Previous](01-create-expenses.md) · [Index](README.md) · [Next](03-balance-engine.md)
