# 09 · Cross-domain policy and gateway closeout

[Task index](README.md) · [Previous: Delivery decisions](08-delivery-decisions.md) · [Next: Nandha code walkthrough](10-nandha-code-walkthrough.md)

This increment extends PR #40's Identity policy work across the implemented
Stage A owners. It does not add a central Rules/Admin backend or implement the
separate guardian, user-type or general administration tasks.

| Task | Implemented acceptance path | Verification |
| --- | --- | --- |
| CU-026 | Owner scoped storage/resolution; Groups status, capacity/age and private membership use stored context; Location/Media enforce their owner rules | Groups/Location/Media PostgreSQL tests; actual owner/gateway journeys |
| CU-027 | Four owners provide authorized paginated history and restore-as-new-version; policy/audit/receipt/outbox commit together | Owner DB tests plus Identity/Groups/Location gateway and Media release acceptance |
| CU-028 | Every admin domain uses conditional reads, guarded writes, audit display and restore controls | Browser transport tests; actual owner operations through APISIX |
| CU-115 | Shared web/native clients reload authoritative snapshots for relevant policy changes, recover cursors and clear denied/disabled data | Real two-instance web/native replay tests and six-owner Media disable/enable acceptance |
| CU-137 | Policy ETag/304 and If-Match/412; current member JSON representations use authorized conditional reads; cache lifetime is credential-bound | Conditional snapshot tests, policy conflict tests and live gateway assertions |
| CU-024 / CU-036 | OpenAPI maps policy/history/rollback and existing feature endpoints to explicit owner upstreams; owner authentication/error behavior survives APISIX HTTPS and mTLS | A06 gateway plus release-member acceptance for Media and Notifications |

Read [the owner/storage walkthrough](../shared/02-scoped-policy-and-client-flow.md)
and [the event/client walkthrough](../services/realtime/12-policy-invalidation.md)
beside the linked source. The first guide includes the before/after map,
migration impact, request ordering and TypeScript/SQL explanations.

## Covered resources and boundaries

Versioned writes are the existing policy update/rollback contracts. Conditional
member reads cover Groups list/detail/members, Location snapshots and Media
album/photo JSON metadata. Query strings identify separate representations.
Binary photo downloads retain fresh authorization and private no-store
behavior. Their upload/completion protections remain the existing grants,
idempotency and database transitions, not invented policy-version fields.

Groups creation retains its existing region selection; resolution uses the
persisted region/organization afterward. The general admin organization
assignment workflow belongs to CU-144. Full-value overrides match current
write contracts; Media legacy nullable keys retain per-key inheritance.
Expenses, Events and Calls joined the same history and restore contract on
27 December 2026; see [the owner walkthrough](../shared/02-scoped-policy-and-client-flow.md).
Historical snapshots identify missing prior values rather than fabricating
an audit trail. Scope and owner authority are checked before returning cached
responses, history or write receipts.

Gateway configuration is generated from OpenAPI paths/methods/upstream ports.
The actual-provider tests verify implemented Stage A services. Future Calls,
Expenses, Events and full Admin behavior are not certified by a configured
route. Production gateway operation and owner sign-off remain separate from
local and hosted software verification. The original live tracker is not
edited automatically by merging this change.

## Verification commands

Run `pnpm lint`, `pnpm typecheck`, `pnpm contracts`, `pnpm build` and
`pnpm test --maxWorkers=2 --testTimeout=15000`. Opt-in owner tests need isolated
PostgreSQL and the established flags/URLs. Live replay uses `REPLAY_TEST=1`;
A06 APISIX uses `A06_GATEWAY_TEST=1`. `pnpm integration:verify` provisions the
dedicated loopback integration databases and runs the six-owner browser/native
journey. Do not redirect those commands to a production database.

Exercise: trace an organization-scoped Media disable from admin input through
commit, producer delivery, scope index, socket and album clearing. Explain why
another organization cannot select that scope through a socket message.

## Executed verification · 23 December 2026

The final local validation pipeline passed lint, root/mobile type checks,
71 OpenAPI paths and 22 event examples, server/web/admin builds and the full
suite: **320 passed, 114 opt-in skips** with two workers and a 15-second limit.
Dedicated owner PostgreSQL checks passed: Groups 1, Location 1, Media 15 and
Identity policy 2. Groups includes real competing edits and stored
region/organization enforcement; Media includes rollback and atomic failure.

A06 gateway and actual two-instance replay/client checks passed **8 tests**.
A05/A06 connected checks passed **8 tests** with one older standalone browser
case skipped. The final six-owner release-member run passed **4 tests**,
including real browser use, Media disable/re-enable on web/native adapters,
photo processing/download, Notifications and profile isolation.

Earlier runs exposed a stale Groups mock argument, missing local Media stream
wiring and a browser teardown ordering issue. Corrections were verified with
focused reruns and the final full pipeline. The browser fixture now closes its
owned gateway/proxy network before Chrome, without increasing the hook timeout
or weakening functional assertions. Hosted CI evidence belongs to the
associated PR; these local results do not assert production/device acceptance.

The first hosted run exposed two older Media fixtures with a hardcoded `v0`
baseline. They now read their inherited scope version before editing, as real
clients do. A blank pre-login Chromium page may retry once when startup asset
requests specifically report `ERR_NETWORK_CHANGED` after Docker networking
starts. Other startup failures still fail immediately; account flows and
mutations are never retried by this startup guard.

[Previous: Delivery decisions](08-delivery-decisions.md) · [End of current task reading path](README.md)
