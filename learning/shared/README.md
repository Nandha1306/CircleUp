# Shared package learning guides

Start from the [shared server](../../packages/server/index.ts) and [fixtures](../../packages/fixtures). Future lessons explain service creation, route registration, health versus readiness, configuration, logging and shared contracts.

Explain how a shared change affects every consuming service and how to verify those consumers. Detailed walkthroughs are still pending.

## Durable event delivery

Read in order: [01 · Durable events](01-durable-events.md), then
[02 · Scoped owner policies and conditional snapshots](02-scoped-policy-and-client-flow.md), then
[03 · Download my data](03-download-my-data.md), then
[04 · Delete my account](04-delete-my-account.md).

Read [01 · Shared durable events](01-durable-events.md) for the actual event validator, Valkey transport and bounded worker loop. It explains syntax alongside the database/stream ordering rules. Then follow the linked Identity producer and Realtime consumer guides; business SQL stays inside each owning service. This implements one session-revocation flow, not a general exactly-once network protocol.

## Combining Groups and Identity readiness checks

The release merge brought Groups' database-aware readiness into [the shared service test](../../tests/service.test.ts). Keep both services' failure expectations: without configured dependencies, Groups responds 503 with status unavailable; Identity responds 503 with its own service/status shape. Liveness remains 200 for both.

```ts
if (name === 'groups' && url === '/readyz') {
  expect(response.statusCode).toBe(503);
  expect(response.json().status).toBe('unavailable');
  continue;
}
expect(response.statusCode).toBe(name === 'identity' && url === '/readyz' ? 503 : 200);
```

continue advances to the next URL in the loop, avoiding an incorrect assertion that Groups' readiness-error response has a service field. The ternary then applies Identity's expected failure to its readiness route; other probe responses still require 200 and a matching service name. Preserve vi.stubEnv and finally/vi.unstubAllEnvs from release so tests do not inherit a developer's database settings. This resolves competing test edits without weakening either service's readiness contract.

Verified after installing the merged lockfile: pnpm check passed lint, root/mobile types, contract checks, 84 ordinary tests and both client/server builds. Fourteen opt-in database cases were skipped by that command; no new database execution is claimed for this test-only conflict resolution. Workflow YAML and Identity documentation links were also checked.

