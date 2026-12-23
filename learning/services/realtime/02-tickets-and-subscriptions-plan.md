# 02 · NA-A04 design and implementation status

[Previous: Revocation consumer](01-revocation-consumer.md) · [Index](README.md) · [Next: Ticket code and logic](03-tickets-code-and-logic.md)

**Study goal:** Connect the ticket-to-socket flow, implementation decisions and acceptance evidence before reading source.

## What changed

Before A04, Realtime had only its A03 event consumer and an HTTP stub. It now issues authenticated short-lived tickets, consumes them once during first-frame authentication, and checks fresh Groups membership for every subscription/cursor request. There is no new database migration: the existing A03 revoked_sessions projection is read through Realtime's own pool.

Acceptance from the [task sheet](../../../docs%20v2/source/stage-a-tasks.json): reused ticket and outsider subscription denied. The existing [UC-09](../../../docs%20v2/02-use-cases.md), [OpenAPI](../../../docs%20v2/openapi.json) and [private proto](../../../docs%20v2/internal.proto) remain the contracts. OpenAPI now describes implemented request transport and frame behavior.

```text
POST /v1/realtime/tickets: Bearer verification → known revocation → random T → Valkey SET NX + TTL
GET /v1/realtime/socket: upgrade → authenticate(T) within 5 seconds → atomic GETDEL → active actor
subscribe(G,cursor?): active actor → fresh Groups RPC → member/owner + available features
 → store subscription → subscribed → optional resync_required(REPLAY_UNAVAILABLE)
close/error/shutdown: clear timers, pending grants and subscriptions; release providers
```

## Implemented decisions

| Area | Current behavior and reason |
| --- | --- |
| Ticket lifetime | 30 seconds capped at original access expiry; atomic GETDEL prevents concurrent reuse across processes. |
| Identity | Established jose verification with public key and trusted issuer/audience/key ID; no Identity database/private signing key. |
| Browser transport | Exact Origin, web header and in-memory Bearer with credentials omitted. Identity's /v1 cookies are not used; mixed cookies are rejected. Native mobile uses Bearer without Origin/cookies. |
| Known revocation | Read only Realtime's A03 projection at issue, consumption and subscribe. Event lag remains explicit; absence is not a synchronous Identity session check. |
| Frames | Authenticate first within five seconds, one actor per socket, strict shapes, no query credentials, no binary frames. |
| Bounds | 4 KiB frames, 8 queued/running frames, 32 groups/socket, 256 active connections/process, 64 KiB output buffer guard. Local fixed-window admission: 120 attempts/minute per immediate peer and 10 ticket issues/minute per actor; map capped at 4096 keys. |
| Membership | Fresh private RPC for every subscribe/cursor request, 1.2-second deadline, active member/owner and feature availability required. Failures deny access. |
| Shutdown | preClose terminates sockets before waiting for Fastify close; onClose releases ticket, RPC and database providers. Safe coded frame errors use best-effort delivery and immediate termination. |
| Readiness | Configured Realtime probes ticket storage, projection table and membership channel; shared probes remain unconfigured and do not certify providers. |
| CI | Existing required event-delivery job also runs real ticket/socket/RPC-fixture acceptance with explicit flags. |

## Study actual code next

[Lesson 03](03-tickets-code-and-logic.md) explains auth.ts, tickets.ts and admission.ts using current code excerpts. [Lesson 04](04-socket-and-membership-code-and-logic.md) explains socket.ts, membership.ts, routes.ts, bootstrap.ts, app.ts and server.ts. Each guide separates TypeScript syntax, framework behavior and business decisions; includes concrete value traces and exercises. Operational commands and expected frames are in the [service README](../../../services/realtime/README.md).

## Verified and pending

The focused Node 24 suite passed 30 cases: 12 service/protocol/admission cases plus 18 integration cases using actual disposable Valkey/PostgreSQL, real HTTP/WebSocket connections and a local gRPC membership fixture. It proves exactly one of eight ticket consumers succeeds, reused socket tickets fail, outsiders cannot subscribe/replay, owner/member decisions work, expiry/revocation are enforced on operations and graceful shutdown closes sockets. A fixture decision is not a deployed Groups membership database or mTLS interoperability result.

Full pnpm check passed: lint, types, contracts, 123 ordinary tests and builds; 51 opt-in cases were skipped there. The 18 A04 integration cases have separate execution evidence above. Hosted CI/deployment are not claimed. Final packaging checks are recorded in the operational README after execution.

A05 supplies retained event history, cursor expiry/gap recovery, fan-out and web/mobile helpers. Authorized cursor requests currently return REPLAY_UNAVAILABLE/resync_required; no fake replay succeeds. A06 supplies coordinated live account/membership/policy invalidation and deployed private TLS integration. New known revocation is rejected on the next protected operation; existing passive sockets are not proactively disconnected by an event callback yet. Access expiry still closes them. Production broker isolation/TLS/ACLs and gateway-wide limits remain deployment work.

Branch feat/na-a04-realtime-tickets is stacked on A03 because PR #15 was still open when work began. Target future PRs at release after the dependency is merged or explicitly disclose the stack. No unrelated local environment/database was modified for verification.


A04 verification: Node 24 focused acceptance passed 30 tests (12 service/protocol plus 18 real Valkey/PostgreSQL/socket/RPC-fixture cases), including a real 1.2-second membership deadline. Full pnpm check passed lint, types, contracts, 123 ordinary tests and builds; its 51 opt-in skips were not counted as integration successes. The final Realtime Node 24 image built from an isolated context containing the required exact source/manifests/contracts, started against disposable providers, returned 200 readiness and stopped on SIGTERM with exit 0. Direct repository-context builds were blocked by an inaccessible Windows dependency link in an unrelated temporary checkout, even with explicit ignores; no temporary checkout was deleted. Hosted CI, public gateway WSS and deployed Groups mTLS interoperability remain unverified. No developer environment/database was modified.
