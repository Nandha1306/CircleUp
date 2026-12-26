# 06. Payment reminders

[Previous](05-poll-inbox.md) · [Notifications index](README.md) · [Next](07-arrival-alerts.md) · [Expenses lesson](../expenses/10-payment-reminders.md)

Previously, Expenses could record payments and show suggested pairs. The new projection turns a creditor's request into one inbox entry for the debtor. No email or push delivery job is created.

## Validate and check membership

The [consumer](../../services/notifications/src/payment-reminders.ts) validates the envelope and reads its IDs. It checks the receipt before asking Groups again. The [membership adapter](../../services/notifications/src/reminder-membership.ts) sends two bounded, authenticated requests. A missing or ineligible member returns false. A network failure throws so the stream entry stays pending for retry.

```ts
const eligible = await canDeliver(groupId, senderId, recipientId);
```

The function returns a Promise of a boolean. Waiting for it prevents an inbox insert before the membership decision. The database statement inserts a receipt and conditionally inserts the inbox row. Unique envelope and reminder IDs make concurrent deliveries safe. A muted group also suppresses the inbox entry. A failed SQL statement rolls back the receipt with the insert.

## Run and investigate

The standalone [worker](../../services/notifications/src/payment-reminder-worker.ts) requires the Notifications database, TLS credentials for Groups, and the event stream URL. It uses its own consumer group. Shutdown closes the stream, RPC client and database pool. If delivery is missing, check worker health and pending entries, then verify the current membership and group mute setting.

## Run the worker

From the repository root, run `pnpm notifications:reminders` with `DATABASE_URL`
set to the Notifications database, `EVENTS_VALKEY_URL` set to the event stream,
and `NOTIFICATIONS_GROUPS_TARGET` and `NOTIFICATIONS_GROUPS_TLS_DIR` set to the
Groups RPC address and service certificate directory. Keep credentials in the
deployment environment or ignored environment files. The certificate directory
contains `ca.pem`, `cert.pem` and `key.pem`. Production streams require TLS.

The root working directory matters because the worker loads the shared event
schema and protobuf from `docs v2/`. The HTTP server does not start this worker.
The Docker image provides `node payment-reminder-worker.mjs` as a separate
process. In the local demo, `pnpm local:up` runs the same consumer alongside the
existing expense publisher.

## Verification

The gateway/Chrome acceptance scenario verifies delivery through the actual
publisher, Valkey stream, mTLS Groups lookup and Notifications database. Its
recipient inbox showed one entry per accepted reminder, while the sender and
other members received none. No email or push delivery job was created.
Duplicate delivery and failed membership lookups are covered by the isolated
database tests in `tests/payment-reminders-db.test.ts`.

The Docker image built successfully and `node payment-reminder-worker.mjs`
rejected missing configuration with the sanitized startup error. The root
`pnpm notifications:reminders` command was checked the same way. Physical phone
acceptance and deployed worker/certificate configuration still require their
separate acceptance runs.

Run `vitest run tests/payment-reminders-db.test.ts` with an isolated PostgreSQL test URL. The tests exercise replay, concurrent processing, failures and skipped membership. Without that URL the suite is skipped. As an exercise, explain why a receipt is saved when a member has left.
