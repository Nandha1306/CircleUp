# 02 · From stream entry to delivery receipt

[Previous · Inbox](01-inbox.md) | [Run the fixture](../../services/notifications/README.md#delivery-runtime-and-integration-decisions) | [Next · Inbox clients](03-inbox-clients.md)

Previously the HTTP service prepared an empty delivery table. Now the
[consumer](../../services/notifications/src/consumer.ts) validates a decoded
event against its stream, resolves the recipient privately, then runs

~~~ts
const outcome = await receive(event,member);
await ack();
~~~

Each await waits for a promise. If storage fails, execution stops before
acknowledgement. If acknowledgement fails, replay hits the unique event
or business reference. For member invitations, one database statement
creates the receipt and permitted inbox item together.

The [worker](../../services/notifications/src/delivery.ts) claims a due row
with a temporary lease. The provider gets a stable key on every retry.

~~~ts
await mail.send(providerKey(job.kind,job.reference_id),letter);
~~~

Only the provider can suppress another send after a crash between acceptance
and persistence. Opt-outs are rechecked on retry. OTP content is resolved
privately and expires independently. Identity issues codes.

Run node --import tsx tests/acceptance/database.mjs after the optional driver
setup. Expect a simulated replay after send to leave one mailbox entry.
The release outbox publishes revocations. Do not use its Realtime group for
email. Notifications now reclaims stale deliveries using a separate group.

## Before and after authentication

Previously only a local demonstration could choose a user. Now each handler
waits for a principal, a function returning the verified account or undefined.

~~~ts
const userId = await authenticate(request);
~~~

The await keyword pauses this handler until verification finishes. A missing
result stops the request with 401 before SQL. An invalid bearer header never
falls back to the demo user. Identity signs the token. The Notifications service
checks the signature, key label, issuer, audience, token purpose, time and member
claims with the public key. Changing an account ID in JSON cannot change the owner.

## What survives a disconnect

~~~ts
yield {stream,value,ack};
~~~

The async generator pauses at yield. The consumer receives the parsed event
and an acknowledgement function bound to this stream ID. If the process dies
after SQL commits, a later consumer reclaims the pending entry. A replay returns
duplicate and can safely acknowledge the existing receipt. A provider timeout
after sending instead needs the same provider key on retry. The mailbox test
demonstrates the distinction. Real delivery needs owner resolvers and a provider.

## Location arrival roster RPC: local-only boundary

The [arrival helper](../../services/notifications/src/arrival.ts) is currently
a local/testable boundary. It is not registered with the production
Notifications stream consumer. Niviya owns the production consumer integration;
this change only makes the helper's Groups roster lookup reliable.

Before: one RPC fetched each roster page with a 1,200ms gRPC deadline.
After: the complete paginated lookup has a 15-second deadline, including page
retries and their waits. The request still asks for at most 200 members at a
time. A retry repeats the same page token, so it does not skip roster entries.

~~~ts
const RPC_DEADLINE_MS = 1200;
const TOTAL_DEADLINE_MS = 15000;
const RETRY_BACKOFF_MS = [50, 100];
~~~

Each page gets at most three attempts. Only gRPC `UNAVAILABLE` and
`DEADLINE_EXCEEDED` are retried, with 50ms and then 100ms waits. Authorization,
invalid argument, not-found and other errors stop immediately. A response must
contain a string array of member IDs and a string cursor. Repeated cursors fail
instead of looping. IDs are kept in a `Set`, which preserves their first-seen
order while removing duplicates across pages.

~~~ts
for (const userId of page.userIds) userIds.add(userId);

if (page.nextPageToken && requestedTokens.has(page.nextPageToken)) {
  throw new Error('Groups repeated a member-list page token');
}
pageToken = page.nextPageToken;
~~~

The Set stores unique values. The cursor check happens before making the next
RPC, so a server that repeats a token cannot make this helper loop forever.
The helper returns only after the final page. If three attempts fail, the
response is malformed, a cursor repeats, or the total deadline expires, it
throws and discards the collected partial list. Once a stream consumer is
integrated, that error must leave the stream item pending; it is not an empty
roster and must not be acknowledged as success. No production consumer,
shared interface or stream wiring is changed here.

Next [Run with PostgreSQL and Valkey](../../services/notifications/README.md#integration-verification).

### Connecting the stream
`runStreamDelivery(url, name, adapters, stop)` binds the schema validator and Valkey reader to the existing consumer and polling worker. The live acceptance script sends a test OTP event and stops after the test mailbox receives it. The HTTP process stays separate. Production needs an authorized invite-to-member lookup, a protected unexpired letter resolver for OTP and invitation references, and a mailer. Only opaque OTP references may travel through events. Resolve them through workload-authenticated Identity. Direct OTP delivery is test-only. Never reconstruct invitation links from hashes.

The guard reads NODE_ENV without a default and checks it again on send, read and clear. Only test or explicitly flagged development can open the mailbox. An unset mode now fails closed.

The required CI event-delivery job also runs `notifications-live.mjs` with NODE_ENV=test, its own `ni_test` database and Valkey database index 4. These fixtures are separate from Identity/Realtime records and stream keys used earlier in the job. The script checks authenticated writes, cross-account denial, stream recovery and delivery through injected test resolvers/mailbox. This does not enable a production resolver or provider. Local Windows verification uses `tests/acceptance/notifications-live.ps1`, which starts and stops fresh disposable stores instead of changing the running developer application.

The disposable live script passed on the combined candidate with latest release: Identity JWT denials, four member endpoints, ownership isolation, Valkey reclaim, retries and injected stream-to-mailbox processing. Root lint/types/contracts/builds and 312 ordinary tests also passed (110 opt-in skips). Hosted CI must verify the final commit separately.

Next [03. Inbox clients](03-inbox-clients.md) and [04. Group event announcements](04-announcements.md).
