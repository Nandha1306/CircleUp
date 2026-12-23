# 05 — Stored group currency

[Previous](04-balances-and-settlements.md) · [Index](README.md) · [Next](06-expense-screens.md)

## Before and after

PR [#48](https://github.com/Nandha1306/CircleUp/pull/48) is merged into
release. This follow-up brings release `4ff8f3b` into the expense feature
branch and verifies the stored-currency flow used by PR
[#45](https://github.com/Nandha1306/CircleUp/pull/45).

Previously the Groups membership response omitted currency. Expenses already
required it, so real requests failed closed. The merged Groups contract now
carries the stored group currency. Expenses reads it through its existing
membership client. No currency is inferred from the region.

## Follow the value

In [internal.proto](../../docs%20v2/internal.proto), the Membership response
includes this field.

```proto
string currency = 7;
```

The number identifies the field on the protobuf wire. Existing clients can
ignore an unfamiliar field. An older Groups server sends no currency, which
the new client receives as missing or empty depending on decoder defaults.

In [membership.ts](../../services/groups/src/membership.ts), the query selects
`g.currency` from the group row alongside membership and policy data. Its
response includes the selected row.

```ts
done(null, {
  ...row,
  active: !!row.role,
  groupFeaturesAvailable: !!row.role && row.enough,
});
```

The spread syntax `...row` copies the selected properties into the response.
The two booleans describe access. The [Expenses route](../../services/expenses/src/routes.ts)
checks access and then validates the currency.

```ts
if (typeof member.currency !== 'string' || member.currency.length !== 3 || !/^[A-Z]{3}$/.test(member.currency)) {
  throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
}
```

The expression checks for three uppercase letters. The error prevents a write
when the provider cannot supply a usable currency. The ledger also records
the currency on first write. A later different currency makes balance reads
fail and new writes conflict, protecting the stored amounts from reinterpretation.

## Local integration

[The integration test](../../tests/expense-groups-integration.test.ts) starts
the real Groups RPC with mTLS, uses isolated PostgreSQL schemas and registers
Expenses with its default authentication and membership clients. The test
issues signed tokens and runs the real session-status RPC with synthetic
session decisions. It seeds a GBP group in region IN and a separate EUR group
in the same region. Fastify's `inject` drives the authenticated HTTP handlers;
Groups and session-status checks cross real mTLS RPC connections. The journey creates and lists an expense, reads
balances, records a pending settlement and confirms it as the recipient.
It also checks denied membership, disabled groups, minimum group size and
a changed stored currency. The fixture updates database rows directly.

Run with Node 24, a disposable `EXPENSES_TEST_URL` or `GROUPS_TEST_URL`, and
`OPENSSL_BIN` if OpenSSL is outside the default location.

```powershell
pnpm exec vitest run tests/expense-groups-integration.test.ts
```

The focused suite passed all four tests locally against disposable PostgreSQL. It also exercises a legacy response without currency and an unavailable Groups RPC, both of which fail closed without writing. Without a database URL the suite is skipped. Local tests do not establish
gateway, deployed Identity, certificate provisioning or device acceptance.

## Deployment order

Deploy Groups with the updated contract before deploying Expenses built with
that contract. During a rollback, roll back Expenses first. An old Groups
response cannot satisfy the new Expenses currency check. Verify the deployed
journey using a group with a known stored currency and authorized member tokens.
The group must meet its size/availability policy. Database changes used by
the test are fixture setup; this increment introduces no currency-editing API.

## Verified results

On 23 December 2026, all four focused real-Groups integration tests passed.
No expense membership callback or authentication callback was injected. The
Groups provider reads its own isolated PostgreSQL schema; Expenses uses a
separate schema. Session decisions are still explicit synthetic fixtures,
although token verification and the private TLS transport are real.

The final `pnpm check` passed on Node 24.22.3 with one Vitest worker: lint,
server/mobile types, contracts, 396 tests and all server/web/admin builds.
Another 140 opt-in integration tests were skipped. This includes release's
new Calls and parent-consent work; it does not establish their deployed
acceptance. The 10 PR metadata cases also passed. Logs are saved locally in
`.tmp/currency-integration-check.log` and `.tmp/currency-pr-format.log`.
The rebuilt `circleup-expenses:currency-integration` image passed its build.
A no-network container check verified that `/app/docs v2/internal.proto`
includes `Membership.currency` at field 7. This checks packaging; it does not
claim deployed RPC acceptance.

The local currency dependency is resolved. Deploying the updated Groups
provider, rebuilding/deploying Expenses with the shared contract and checking
the gateway/browser/phone flow remain the operational acceptance steps.

```text
Task ID: CU-050 / CU-051 / CU-054 currency integration follow-up
G Status: Partially implemented
J Blocker: No local currency-code blocker. Groups-first deployment and gateway/browser/phone acceptance remain pending.
O Completed work: Merged PR #48's release contract, preserved Calls and Expenses wiring, verified real Groups RPC GBP/EUR flow and legacy/outage failure behavior, rebuilt and checked the image contract.
P Remaining work: Updated PR #45 review and CI, merge, Groups-first deployment and deployed acceptance. Screens, policy administration and event publication remain separate increments.
Q Evidence: 23 Dec 2026; four real-Groups integration tests; pnpm check passed (396 passed, 140 skipped); 10 PR metadata cases; Docker build and no-network contract packaging check passed. Release base 4ff8f3b; follow-up implementation SHA recorded in PR #45.
```

Practice: predict what happens if a GBP ledger exists and the group row later
contains EUR. Check the balance and write error codes in the integration test
and repository.
