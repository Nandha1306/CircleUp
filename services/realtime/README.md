# Realtime event consumer (NA-A03)

Realtime now has a standalone consumer that persists Identity session revocations in its own database. Tickets, WSS authentication, subscriptions and live disconnect enforcement remain NA-A04; this worker does not implement those endpoints.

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
