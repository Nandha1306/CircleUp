# Realtime event consumer (NA-A03)

Realtime has an NA-A03 revocation consumer, NA-A04 one-use tickets and membership-gated sockets, and NA-A05 bounded replay with actual Groups/Location producers and explicit web/mobile member hosts. A06 adds idle-socket revocation, replay race checks, private mTLS acceptance, MFA-backed policy grants and owner live-session checks. Default release applications retain their existing login and Media screens.

## Data flow

Identity commits session revocation plus an outbox event, then a separate publisher appends to identity.events. Realtime validates account.revoked, inserts a unique (consumer_name,event_id) receipt and its revoked-session projection in one transaction, commits, then ACKs the stream entry. Duplicate publication/redelivery does not repeat the business effect. The event's UUID is distinct from each Valkey entry ID.

Database: circleup_realtime, using REALTIME_DATABASE_URL only. Migration 001 creates realtime.processed_events, realtime.revoked_sessions, realtime.delivery_failures and the version table. This migration command requires the database to exist; it does not create a database or access Identity tables.

## Configure and run

1. Create a dedicated circleup_realtime PostgreSQL database/user through your normal local database setup. Keep it separate from circleup_identity.
2. Copy [config.events.example.env](config.events.example.env) to ignored .env.events.local at the repository root. Supply the Realtime URL and authenticated TLS Valkey URL/CA. A disposable local loopback fixture may explicitly use redis:// with EVENTS_LOCAL_FIXTURE=1 outside production; normal configuration requires rediss:// with certificate validation.
3. Apply Identity migration 003 with `pnpm run identity:migrate`, and Realtime migration 001 with `pnpm run realtime:events:migrate`. Never migrate implicitly at worker startup.
4. In separate root terminals run `pnpm run identity:demo`, `pnpm run identity:publish` and `pnpm run realtime:consume`. HTTP, producer delivery and consumer recovery have separate lifecycles. Existing HTTP ports remain unchanged; these workers add no public listener.
5. Sign in and log out using the Identity API, or exercise refresh replay. Identity immediately enforces its own stored revocation. The publisher/consumer should then persist the corresponding Realtime projection asynchronously.

Worker logs report safe healthy/retrying transitions and attempted work counts without bodies/credentials. Worker health does not mean the entire backlog is empty. Inspect producer pending count/oldest creation time, its attempts/last_error, consumer delivery_failures and Valkey XPENDING with your authorized database/Valkey tooling. Realtime HTTP's existing stub readiness is not event-worker readiness.

Images contain server.mjs plus publisher.mjs (Identity) or consumer.mjs (Realtime), and migrate.mjs with SQL files. Override the command with `node publisher.mjs`, `node consumer.mjs` or `node migrate.mjs` for the respective one-off/worker process. Default image commands still start HTTP. Container migration paths use IDENTITY_MIGRATIONS_DIR or REALTIME_MIGRATIONS_DIR; source CLI commands resolve files beside the module by default.

## Recovery and limits

- The group realtime-revocations-v1 starts at retained history only when first created. Existing group progress is preserved. Process names are unique; logical receipt identity is stable.
- Every pass handles bounded new/recovered batches. XAUTOCLAIM scans idle pending entries (normally 30 seconds). No BLOCK call is used: an abortable 500 ms worker idle delay avoids tying up the command connection. Expired publisher claims recover after a 60-second lease; stale-token completion cannot overwrite a newer lease.
- Processing attempts are stored durably. After five failures, bounded bodies are preserved in identity.events.dead-letter before the original ACK. DLQ failure keeps the original pending. A crash between append/ACK may duplicate a dead letter. Preserve the original event UUID when replaying the same event.
- Oversized bodies are not truncated-and-ACKed; they stay pending and require operator action. DLQ bodies are untrusted raw input: restrict access and do not log them.
- Published outboxes and receipts are retained. There is no automatic trimming/expiry or general redrive endpoint. Agree a replay/redrive horizon before deleting receipts or stream entries. Valkey persistence/AOF, no-eviction deployment, TLS/ACL provisioning and backups remain deployment responsibilities. Worker restart acceptance does not prove recovery from broker data loss.
- The consumer is specifically for account.revoked. Future Identity event types need an explicit skip/handler decision rather than being silently treated as session revocations. Different event types may require ordering rules; this implementation makes no generic ordering guarantee.

## Test and learn

Run ordinary `pnpm check` for unit/types/contracts/builds. Real delivery tests require disposable PostgreSQL databases with the exact producer/consumer names plus Valkey:

```powershell
$env:EVENTS_TEST = '1'
$env:EVENTS_LOCAL_FIXTURE = '1'
# Supply disposable IDENTITY_DATABASE_URL, REALTIME_DATABASE_URL and EVENTS_VALKEY_URL.
pnpm exec vitest run tests/event-contract.test.ts tests/event-delivery-integration.test.ts --maxWorkers=2
```

The dedicated CI event-delivery job supplies these fixtures and is required by the gate. Tests terminate actual child processes at publish-before-mark, before consumer COMMIT and after COMMIT-before-ACK, then restart and verify recovery. Additional cases cover rollback, duplicate races, fencing, disconnect/reconnect, poison retries and failed dead-letter delivery. Do not use development/production databases for these fault tests.

Local learning guides: [consumer code and logic](../../learning/services/realtime/01-revocation-consumer.md), [Identity producer](../../learning/services/identity/12-outbox-code-and-logic.md), [shared protocol/lifecycle](../../learning/shared/01-durable-events.md). The guides remain under the existing local ignore rule.

## NA-A04 ticket and socket operations

Copy config.example.env to ignored .env.realtime.local and supply your dedicated Realtime database URL, ticket Valkey URL, trusted Identity public-key path/labels and Groups RPC TLS settings. Match the labels to Identity; never copy its private signing key. Use existing migration 001 before startup. Tests below use disposable databases, not the developer account database. No A04 migration is added.

Run `pnpm run realtime:serve` in a separate terminal alongside the existing A03 consumer. Startup checks dependencies; /readyz returns 503 if ticket storage, projection or membership channel becomes unavailable. /healthz only proves this process responds. Neither proves zero revocation lag. Normal service TLS/mTLS uses /run/tls files; explicit CIRCLEUP_LOCAL=1 permits direct loopback HTTP outside production. Public WSS remains through APISIX. A disposable loopback ticket/RPC fixture additionally requires REALTIME_LOCAL_FIXTURE=1; production requires validated TLS and private RPC mTLS.

POST /v1/realtime/tickets with no body or query:

```http
Authorization: Bearer YOUR_ACCESS_TOKEN
X-CircleUp-Client: mobile
```

For browser fetch, use web, the exact configured HTTPS Origin, the in-memory access token and credentials: omit. Cookies are rejected on this endpoint. The Identity access cookie's /v1 path is not used as ticket transport. A 201 response contains {ticket,expiresAt} with no-store; lifetime is 30 seconds capped at access expiry. Never put the ticket in a URL or logs.

Connect to /v1/realtime/socket and send this first text frame within five seconds:

```json
{"type":"authenticate","ticket":"THE_RETURNED_TICKET"}
```

Expected frame: {"type":"authenticated"}. Reusing that ticket on any socket is denied. Then send:

```json
{"type":"subscribe","groupId":"YOUR_GROUP_UUID"}
```

Groups must report active member/owner and available group features. Success returns subscribed with groupId and membership revision. An outsider receives SUBSCRIPTION_DENIED and closes. An unavailable RPC denies with DEPENDENCY_UNAVAILABLE. Unsubscribe uses {type:unsubscribe,groupId} and is idempotent. Configured A05 replay uses opaque group/generation/sequence cursors and event/resync/ready frames as described below; legacy bare stream IDs request snapshot recovery. Injected A04 fixtures without a replay store retain REPLAY_UNAVAILABLE.

Socket Origin must equal the configured browser Origin if supplied. Missing Origin supports native clients, still requiring the ticket. Binary frames, unknown fields, repeated authenticate and operations before authentication fail. Limits: 4096-byte frames, eight queued/running operations, 32 subscriptions/socket, 256 connections/process and 64 KiB buffered-output guard. Admission limits are local to each process: 120 realtime attempts/minute per immediate peer IP and ten ticket issues/minute per actor. Configure gateway-wide limits and trusted forwarding deliberately; arbitrary forwarded headers are not trusted. No end-to-end event fan-out is claimed yet.

Fatal errors send a safe error frame when possible, request close and immediately terminate. Clients must handle socket close even if no error frame/close code arrives. Shutdown terminates connections and clears timers/subscriptions. Logging is disabled for this HTTP application to avoid recording credentials; operational startup/readiness messages remain safe categories. Add structured metrics separately without raw frames/tickets.

Known session revocation is checked against the A03 projection on issuance, consumption, subscribe and every socket poll, including idle sockets without replay. Every instance independently checks its own sockets. Membership and group availability are checked for subscriptions even without replay, and again after replay I/O before sending frames. Authorization errors retain INVALID_SESSION/SUBSCRIPTION_DENIED so clients clear protected views. Polls normally start one second after the previous pass; owner RPC time, queued work and asynchronous event lag add delay. This is not an immediate or fixed-latency guarantee. Original access expiry still closes sockets; ticket expiry controls initial consumption only.

`REALTIME_TLS_DIR` selects the production HTTPS listener's mounted key.pem, cert.pem
and ca.pem directory (default /run/tls); client certificates remain mandatory.
Groups' `GROUPS_MEMBERSHIP_TLS_DIR` also permits actual mTLS in local acceptance.
Run `pnpm exec vitest run tests/a06-revocation.test.ts tests/a06-tls.test.ts` for
actual socket/TLS tests with explicit memory decision fixtures. With the disposable
A05 provider environment, run `A05_FULL_TEST=1` and
`pnpm exec vitest run tests/a05-complete.test.ts tests/a06-providers.test.ts --maxWorkers=1`
to exercise real membership removal, mTLS owner calls and Identity logout/outbox/projection.
A06 provider tests cover real MFA/scopes and Groups/Location HTTP logout denial.
`A06_GATEWAY_TEST=1` runs tests/a06-gateway.test.ts against actual APISIX/mTLS owners.
Production rollout remains separate from disposable local acceptance.

### A04 acceptance tests

```powershell
$env:REALTIME_TEST = '1'
$env:REALTIME_LOCAL_FIXTURE = '1'
# Supply disposable REALTIME_TICKETS_URL and REALTIME_DATABASE_URL (circleup_realtime).
pnpm exec vitest run tests/realtime-tickets.test.ts tests/realtime-integration.test.ts --maxWorkers=2
```

The real socket suite uses a local gRPC membership fixture. It does not claim production Groups TLS interoperability. The required event-delivery CI job runs it explicitly; ordinary pnpm check skips the opt-in cases. Source guides: [tickets and actor code](../../learning/services/realtime/03-tickets-code-and-logic.md), [socket and membership code](../../learning/services/realtime/04-socket-and-membership-code-and-logic.md). Learning remains under the existing local ignore rule.


A04 verification: Node 24 focused acceptance passed 30 tests (12 service/protocol plus 18 real Valkey/PostgreSQL/socket/RPC-fixture cases), including a real 1.2-second membership deadline. Full pnpm check passed lint, types, contracts, 123 ordinary tests and builds; its 51 opt-in skips were not counted as integration successes. The final Realtime Node 24 image built from an isolated context containing the required exact source/manifests/contracts, started against disposable providers, returned 200 readiness and stopped on SIGTERM with exit 0. Direct repository-context builds were blocked by an inaccessible Windows dependency link in an unrelated temporary checkout, even with explicit ignores; no temporary checkout was deleted. Hosted CI, public gateway WSS and deployed Groups mTLS interoperability remain unverified. No developer environment/database was modified.

## NA-A05 replay and shared client

The canonical feature paths are now **/v1/realtime/tickets** and **/v1/realtime/socket**, matching gateway forwarding. The old unprefixed paths are removed. Browser ticket fetch must still omit cookies explicitly because Identity's cookie path covers /v1. No credentials belong in a socket query string.

Configured bootstrap creates a separate replay-cache connection using REALTIME_REPLAY_URL, falling back to REALTIME_TICKETS_URL with an isolated namespace. No new PostgreSQL migration is required. Replay history is disposable metadata: at most 15 minutes/1000 entries per group; 100 entries per page and 500 entries before initial catch-up switches to snapshot recovery. It stores invalidation kind/ID/cursor, never coordinates or credentials. Valkey server time governs age pruning. An idle cache generation expires even if clients poll it.

A cursor is an opaque group UUID/generation UUID/sequence string. Initial, expired, trimmed, wrong-group, reset or future cursors request an authorized snapshot. Legacy bare stream IDs force resync. After subscribed, the server emits resync_required with cursor/code, event with id/groupId/kind/cursor, and ready with groupId/cursor. Configured sockets recheck active session and Groups membership for every read batch. Each socket tails the same ordered shared log on a non-overlapping one-second polling loop, so replay and live delivery have no separate handoff window. Multiple instances each read the entries needed by their own sockets; work is not divided through one consumer group. Polling/RPC load requires measurement before scale-out; this is not a latency SLA.

The client buffers frames in order, loads its authorized snapshot on resync and commits a bookmark only after applying data. Contiguous invalidations can coalesce because they reload full snapshots rather than execute business side effects. Incoming gaps/overflow force fresh recovery. It obtains a new ticket on every reconnect, caps retry backoff at 30 seconds, times out ticket/handshake at ten seconds and snapshot loading at five seconds, and guards late callbacks with an epoch. Logout/account switch must dispose the actor-specific instance. Client status is not an assertion that every group is live; hosts should treat it as connection/recovery feedback.

**Actual A05 integration:** Groups/Location transactions now persist stable event IDs in owner outboxes. Separate publishers write groups.events/location.events; the group-feed worker validates approved membership.changed/share.stopped/location.changed envelopes, appends safe replay invalidations then ACKs. There is no public ingestion endpoint. Web member mode and the native host use actual Identity sessions and authorized Groups/Location snapshots. The default development demo remains separate. Email delivery and certificates remain explicit acceptance fixtures; map positions remain simulated.

Configure the owner templates, then run groups:migrate and location:migrate once. In separate terminals start groups:publish, location:publish and realtime:groups alongside the existing API and revocation workers. These workers use each owner's database/stream credentials; Realtime never reads the producer databases. Groups/Location images include publisher.mjs and migrate.mjs (pass groups or location); the Realtime image includes group-feed.mjs. Read [Groups setup](../groups/README.md), [Location setup](../location/README.md) and [actual screen setup](../../learning/services/realtime/10-member-screens-and-verification.md).

The new A05_FULL_TEST/A05_BROWSER_TEST acceptance suite uses real signup, age eligibility, joins, producer dispatch and rendered browser login. It proves actual expired-history snapshot recovery in Chrome and the native adapter, plus removed-member denial and failure handling. CI installs Chromium and runs this suite against disposable owner databases. Full final integration/image verification must be rerun after the local Docker storage failure; hosted CI, physical devices and deployed gateway/TLS interoperability are separate evidence.

Run the additional suites only with disposable providers:

```powershell
$env:REPLAY_TEST = '1'
$env:REALTIME_LOCAL_FIXTURE = '1'
# Set REALTIME_REPLAY_URL and REALTIME_TICKETS_URL to disposable loopback Valkey indices.
# Set GROUPS_TEST_URL to a disposable PostgreSQL database with schema creation rights.
pnpm exec vitest run tests/realtime-replay.test.ts tests/realtime-client.test.ts tests/realtime-replay-integration.test.ts --maxWorkers=2
```

The required event-delivery CI job executes these suites. Acceptance uses actual Groups RPC code and seeded synthetic memberships, real Valkey TTL/trim and real sockets on two app instances. It runs web/mobile adapters with fixture JWTs and snapshot callback values; it does not execute physical Android or rendered browser login screens. On Node 24 the whole opt-in maintained suite passed **201 tests with zero skips**; full pnpm check passed lint/types/contracts, **138 ordinary tests**, application builds and 63 intentional opt-in skips that have separate evidence above. Hosted CI remains pending.

Read the local [server replay lesson](../../learning/services/realtime/06-replay-server-code-and-logic.md), [client logic lesson](../../learning/services/realtime/07-reconnect-client-code-and-logic.md) and [integration lesson](../../learning/services/realtime/08-web-mobile-integration.md) in order. Package usage is in [the shared client README](../../packages/realtime-client/README.md).

Authenticated sockets send a heartbeat frame every ten seconds; clients reconnect after 25 seconds without a validated frame. New group subscription handshakes are serialized and bounded at 30 seconds. An initial 510-command unbounded fixture burst hit the two-second cache command budget; catch-up acceptance now seeds bounded 25-write batches without increasing timeouts. Producer adapters must apply backpressure/retry idempotently; burst-load throughput is not certified by these tests.


Final A05 packaging verification: the Node 24 Realtime image built from an isolated context containing the required current source/manifests/runtime contracts (avoiding the existing unrelated Windows temporary-checkout link issue). The bundled application started against disposable providers, returned readiness 200, exposed the canonical ticket route (403 for missing credentials) and rejected the obsolete route (404), then stopped on SIGTERM with exit code 0. This is local packaging/startup evidence, not deployed gateway or device acceptance.
## Release host integration

See the [release integration lesson](../../learning/realtime/01-release-integration.md). Use `pnpm web:member` for the web realtime host or `EXPO_PUBLIC_REALTIME_MEMBER=1` for its mobile host; default release login/Inbox/Albums stay available in their existing mode. These hosts currently have separate sessions.
