# 05 · A05 design and implementation status

[Previous: A04 socket/membership code](04-socket-and-membership-code-and-logic.md) · [Index](README.md) · [Next: Server replay code](06-replay-server-code-and-logic.md)

**Study goal:** Connect replay, cursor recovery, real producer delivery and signed-in client lifecycle.

## Implemented in this branch

- Corrected the audited gateway mismatch: service and gateway use /v1/realtime/tickets and /v1/realtime/socket. Unprefixed routes are removed; examples and tests are updated. The direct gateway-style handler regression passes; deployed gateway/provider acceptance remains separate.
- Added disposable Valkey group history, atomic append/dedup/age-and-count pruning, canonical UUIDs and group/generation/sequence bookmarks. Defaults retain 15 minutes/1000 entries. Pages contain at most 100; initial catch-up caps at 500 before resync.
- Added ordered socket replay/live tailing with fresh session/membership checks each batch, bounded queues, explicit event/resync/ready frames and shutdown cancellation. Tail polling avoids a separate catch-up/live handoff race; each instance reads its own clients' cursors.
- Added shared browser/native factories and React hook, fresh-ticket reconnect, applied versus received bookmarks, invalidation coalescing, snapshot timeout/cancellation, stale-epoch guards and protected state clearing.
- Added an internal existing-schema membership/share event adapter. Only safe invalidation metadata enters replay; historical coordinates/private account events never become group history.

## Changes from the original plan

The bounded replay implementation stores one JSON document per group and atomically updates it in Lua, rather than creating a second durable stream or database log. At these fixed limits the full document is bounded and easy to validate. Server TIME controls pruning; an explicit generation detects reset. The cursor is therefore group/generation/sequence, not a bare Valkey stream ID. Old bare IDs trigger resync. Replay itself needs no SQL table. Actual producer integration adds Groups 004 and Location 003 through explicit owner migration commands.

Each socket polls the same ordered history every second instead of switching between a replay reader and process-local live listener. This prevents a handoff gap and works across multiple instances, at the cost of per-group RPC/cache polling load. Revisit that implementation after measured load evidence; do not claim a throughput/latency SLA from the acceptance suite.

Initial or invalid history sends a snapshot boundary and continues retaining/tailing newer invalidations. The client serializes snapshot work and guards cursor application, so events arriving during a reload remain queued/coalesced for a subsequent authoritative fetch. Snapshot APIs must return current authorized data; they are not supplied by this helper.

## Earlier helper verification (before the final provider integration)

The Node 24 maintained suite ran with all opt-in flags against disposable PostgreSQL/Valkey: **201 tests passed, zero skips, 23 files**. Full pnpm check passed lint, root/mobile types, contracts, 138 ordinary tests and server/web/admin builds. Its 63 opt-in skips have separate execution evidence above. Focused cases prove duplicate append, ordered pages, trim boundary, actual TTL/generation expiry, uppercase UUID normalization, reconnect with a new ticket, snapshot failure/timeout, cancellation/coalescing and two-instance delivery. Acceptance uses the actual Groups membership RPC implementation.

A reconnect with an expired history key triggered resync_required, reloaded its snapshot callback and reached live again. The snapshots/feed/JWTs/memberships in that harness are explicitly synthetic, with real transport/storage/provider implementation around them. This is helper/replay acceptance, not a finished product login-to-map demonstration. Hosted CI, physical Android and deployed gateway/mTLS remain unverified.

## Actual producer and screen integration

The former owner/provider gaps are implemented: Groups and Location write transactional outboxes, separate publishers deliver owner streams, and Realtime's group-feed worker validates, appends safe invalidations and ACKs. Actual Identity login and authorized Groups/Location snapshots are wired into web member mode and the mobile host. The old demo remains separate. Read lessons 09 and 10 for synchronized code and logic.

The focused suite passed ten new tests: actual provider/browser/native-adapter flows plus session lifecycle cases. It exercises automatic pin delivery, expired-history recovery, removal denial, failed publish retry, rollback and poison/dependency handling. Email delivery and temporary signing keys/certificates are explicit fixtures. No phone was attached, so physical-device verification remains pending.

The updated normal pnpm check passed 167 ordinary tests, lint/types/contracts and builds. A later all-integration run and the new image builds were interrupted by Docker I/O/read-only errors when C: filled. Hosted CI run 50724985320 subsequently passed the full gate, including the new images and actual-provider/browser acceptance. The failed local run is retained as history; an explicit local rerun is now in progress. Final evidence is in [the verification record](../../verification/2026-12-21-a05-completion.md).

A06 proactive policy/revocation and deployed TLS authorization remain separate work. Map positions remain simulated; no GPS or persistent client credential storage was introduced.

## Reading order and source map

[06 server replay](06-replay-server-code-and-logic.md) explains replay.ts, the atomic Lua document update, approved ingestion and changed socket methods. [07 shared client](07-reconnect-client-code-and-logic.md) explains protocol validation, received/applied bookmarks, cancellation and reconnect state. [08 platform integration](08-web-mobile-integration.md) explains web/native factories, the React hook, host callbacks and actual fixture limits. Operational commands are in the [Realtime README](../../../services/realtime/README.md).

Branch: feat/na-a05-replay-client, based on the A03/A04 stack. Future PR target remains release; synchronize after dependency merges. Unrelated local edits and developer databases/configuration are preserved. Docker local-stack work remains postponed.


Earlier replay-core packaging verification (before this producer integration): the Node 24 Realtime image built from an isolated context containing the required current source/manifests/runtime contracts (avoiding the existing unrelated Windows temporary-checkout link issue). The bundled application started against disposable providers, returned readiness 200, exposed the canonical ticket route (403 for missing credentials) and rejected the obsolete route (404), then stopped on SIGTERM with exit code 0. This is local packaging/startup evidence, not deployed gateway or device acceptance.
