# 11 · NA-A03: design and implementation status

[Previous: Implementation checklist](10-implementation-checklist.md) · [Course index](README.md) · [Next: Producer code and logic](12-outbox-code-and-logic.md)

**Study goal:** Explain how a committed revocation reaches another service, why delivery repeats and why the consumer applies its database effect once.

## Implemented flow

NA-A03 acceptance is “Duplicate event applies once after restart.” The implementation is on feat/na-a03-event-outbox. This replaces the earlier proposal; source walkthroughs are in [lesson 12](12-outbox-code-and-logic.md), [shared transport](../../shared/01-durable-events.md) and [Realtime consumer](../realtime/01-revocation-consumer.md).

The existing account.revoked envelope describes ONE session/login family through data.sessionId. It does not suspend every device or the whole account. Logout and refresh replay trigger the same conditional active-to-revoked transition. Repeated revocation creates no second logical event.

```text
Identity transaction: revoke session + insert event_outbox → COMMIT
Publisher: claim due rows → XADD identity.events → mark published
Realtime transaction: unique receipt + revoked_sessions projection → COMMIT → XACK
Crash: expired lease or XAUTOCLAIM → same business UUID → receipt skips duplicate effect
```

## Decisions and changes from the proposal

| Concern | Current implementation and reason |
| --- | --- |
| Stable identity | Generate event UUID/envelope once inside the producer transaction; each publication has a separate Valkey entry ID. |
| Atomicity | Use the same PostgreSQL PoolClient for session update and outbox insert. Failed insert rolls both back. Valkey is outside this transaction. |
| Publisher coordination | Atomic SKIP LOCKED claims, normally 10 rows and a 60-second database-clock lease. Token fencing rejects stale completion. Retry preserves the UUID and uses capped backoff. |
| Consumer ownership | Separate circleup_realtime database. Receipt key is (logical consumer,event UUID); receipt and revoked-session projection commit together. |
| Recovery | Stable group starts at retained history; unique process names own pending entries. XAUTOCLAIM keeps its scan cursor and normally reclaims after 30 seconds idle. |
| Connection use | Bounded nonblocking XREADGROUP with a 500 ms abortable worker delay replaces the proposed separate blocking connection. ACK/control commands cannot be starved by BLOCK. |
| Failures | Durable five-attempt budget, then confirmed dead-letter append before ACK. Failed append leaves the original pending; duplicate dead letters remain possible. Oversized input stays pending for operator action. |
| Organization | Consumer effect stays in repository.apply rather than a separate trivial handler. Shared worker.ts handles signals and safe status logs. Restart tests share one integration suite plus a child-process helper. |
| Correlation | HTTP passes request.id. Optional generated UUID preserves existing direct/test callers; no HTTP global is read. |
| Deployment | Separate HTTP/publisher/consumer/migration commands; both Node 24 images contain their runtime schema and SQL. CI event-delivery is required by the gate. |

A receipt is a durable record that an effect committed. ACK tells Valkey the group finished one stream entry. These are different records in different systems, so commit must precede ACK. Delivery is at least once; the once-only guarantee applies to the retained, transactional PostgreSQL effect, not arbitrary external network/email calls.

## Actual files

```text
packages/events/{contract,stream,worker}.ts
services/identity/migrations/003_identity_event_outbox.sql
services/identity/src/events/{repository,publisher,worker,migrate}.ts
services/identity/src/sessions/{repository,service,types}.ts
services/identity/src/routes.ts
services/realtime/migrations/001_revocation_receipts.sql
services/realtime/src/events/{database,repository,consumer,worker,migrate}.ts
tests/event-contract.test.ts
tests/event-delivery-integration.test.ts
tests/helpers/event-process.mts
```

## Verification and remaining boundaries

Real disposable PostgreSQL 16/Valkey 8.1 fixtures passed 11 event tests, including actual worker process exits after XADD, before consumer COMMIT and after COMMIT before ACK. Tests also cover rollback, duplicate races, fencing, transport disconnect/reconnect, durable poison attempts and failed dead-letter append. The existing 23 Identity PostgreSQL cases passed in the focused run. Full Node 24 pnpm check passed: 111 ordinary tests, 34 opt-in skips, lint, types, contracts and application builds. Opt-in skips are not counted as passing integration tests.

Both Node 24 container images built and their bundled migration commands ran against disposable databases. Hosted CI and deployment are not claimed. No developer account database was migrated for these checks.

NA-A04 will consume the projection for ticket/socket authorization; tickets, subscriptions and actual socket disconnection are still pending. Broker persistence/AOF, no-eviction, TLS/ACL provisioning and backups are deployment prerequisites. Process restart tests do not prove recovery from broker data loss. No automatic stream/receipt/outbox deletion or general redrive API exists; agree replay horizons before adding retention. Keep original UUIDs during recovery/redrive.

## Explain-back exercise

Trace a logout for session S1 belonging to user U1. Draw the two PostgreSQL commits and the stream append/ACK between them. Then stop the consumer after its COMMIT: explain why the restarted process sees the old receipt and does not repeat the effect. Explain why another session S2 is unaffected.

[Previous: Implementation checklist](10-implementation-checklist.md) · [Course index](README.md) · [Next: Producer code and logic](12-outbox-code-and-logic.md)
