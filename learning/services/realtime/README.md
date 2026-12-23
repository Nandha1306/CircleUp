# Realtime learning guide

This area covers one-use socket tickets, subscriptions, authorization, cursors and event replay.

Start from the [service source](../../../services/realtime) and the [HTTP contract](../../../docs%20v2/openapi.json). Read the actual implementation before writing a lesson; contract entries may describe future behavior.

## Lesson index

1. [Revocation consumer: code and logic](01-revocation-consumer.md): consumer-owned receipts/projection, commit-before-ACK, failure budget and process restart recovery.
2. [NA-A04 design and implementation status](02-tickets-and-subscriptions-plan.md): scope, implemented decisions, evidence and remaining boundaries.
3. [Tickets: code and logic](03-tickets-code-and-logic.md): public-key actor verification, HTTP transport, atomic consumption and separate expiry deadlines.
4. [Sockets and membership: code and logic](04-socket-and-membership-code-and-logic.md): state, frame queue, RPC decisions, cleanup, startup and tests.
5. [NA-A05 design and implementation status](05-replay-and-client-plan.md): implemented replay/client/provider flow, verification, decisions and environmental checks.
6. [Server replay: code and logic](06-replay-server-code-and-logic.md): atomic bounded history, cursors, batch authorization and ordered tailing.
7. [Reconnect client: code and logic](07-reconnect-client-code-and-logic.md): state, fresh tickets, snapshot recovery, cursor application and cancellation.
8. [Web/mobile integration](08-web-mobile-integration.md): platform adapters, shared React hook, host responsibilities and fixture boundaries.
9. [Actual producers and member access](09-producers-and-member-access.md): owner transactions, stable delivery, pending recovery, shared verification and explicit migrations.
10. [Signed-in screens and verification](10-member-screens-and-verification.md): TypeScript/React explanations, actual login/snapshot callbacks, refresh, setup and acceptance.

11. [Live revocation and private TLS](11-live-revocation-and-tls.md): idle checks, replay races, mTLS acceptance and remaining scope.
12. [Scoped policy invalidation](12-policy-invalidation.md): four owner streams, trusted scope metadata, snapshot revalidation and web/native feature toggles.

Read [shared event code](../../shared/01-durable-events.md) before changing transport behavior and [Identity's producer](../identity/12-outbox-code-and-logic.md) to trace the event from its originating transaction.

## Verification boundary

This initial index does not certify feature completion or test results. Each lesson must name what was implemented, what was verified and any remaining fixtures or limitations.

