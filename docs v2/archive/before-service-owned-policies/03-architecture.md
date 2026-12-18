# 3. TypeScript microservice architecture

## Request and data flow

```mermaid
flowchart LR
  Clients["Web, mobile and admin"] -->|"HTTPS and WSS · 443"| Gateway["Apache APISIX"]
  Gateway -->|"HTTPS with mTLS"| Services["Independently deployed TypeScript services"]
  Services -->|"gRPC with mTLS for synchronous decisions"| Peers["Identity, Groups, Rules and Calls"]
  Services -->|"TLS · streams, cache and live state"| Valkey
  Services -->|"TLS · service-owned transactions"| Postgres["PostgreSQL"]
  Services -->|"Private HTTPS · validated photo objects"| Store["S3-compatible storage"]
  Gateway -->|"HTTPS and WSS signaling"| SFU["LiveKit SFU"]
  Clients -->|"Encrypted WebRTC media via SFU or TURN"| SFU
```

The browser and mobile app use APISIX for every product REST, media-file and WebSocket request. HTTP routing does not give clients direct access to infrastructure or service ports. APISIX routes the LiveKit HTTPS/WSS signaling host, while encrypted WebRTC media uses ICE with the SFU or TURN as required. Media transport ports carry that traffic only. Confirm this exception with the team and DevOps before deployment.

## Services, ports and ownership

Port numbers are proposed container listeners and are stable across environments. Service names are private DNS names. Only APISIX and the dedicated WebRTC endpoints have public listeners.

| Service | Owner | TLS REST or WSS | Private gRPC | Owns |
| --- | --- | ---: | ---: | --- |
| identity | Nandha | 8101 | 9101 | Users, DOB, OTP and sessions, admin MFA and revocation. |
| groups | Pavi | 8102 | 9102 | Groups, invites, members and ownership. |
| rules | Niviya | 8103 | 9103 | Versioned policies and scope resolution. |
| realtime | Pavi | 8104 | | Socket subscriptions, tickets and replay state. |
| location | Pavi | 8105 | | Share lifecycle, pins and current live points. |
| media | Mohan | 8106 | | Uploads, quota, album and access grants. A separate worker image command processes jobs for this same domain, with no public route. |
| notifications | Nandha | 8107 | | Delivery attempts, devices, preferences and inbox. |
| expenses | Mohan | 8108 | | Expenses, balances and settlement ledger. |
| calls | Nandha | 8109 | 9109 | Call metadata, grants, room limits and session state. |
| events | Niviya | 8110 | | Events, RSVP, durable reminder schedule and announce behavior. |
| admin | Niviya | 8111 | | Reports, audit and moderation orchestration. |

| Component | Port and exposure |
| --- | --- |
| APISIX edge | Public TCP 443. Optional TCP 80 redirects to HTTPS. Its management listener (proposed 9180) and any configuration store stay private. |
| PostgreSQL and Valkey | Private TCP 5432 and TCP 6379 with TLS enabled. Disable any parallel plaintext listeners. |
| Object storage | Private HTTPS endpoint, proposed TCP 9000 for self-hosted S3 API. Media proxies upload and download through its APISIX routes and rechecks group access. |
| LiveKit | Private signaling upstream on TCP 7880, reached through a private TLS proxy or equivalent workload TLS endpoint behind APISIX. Proposed public ICE UDP 7882 in single-port mode and TCP 7881 fallback. Where used, TURN/TLS defaults to TCP 5349 behind a network load balancer, or TCP 443 on a dedicated endpoint without one. DevOps verifies the allocation on web and mobile. [LiveKit ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/) |

No service uses another service's database, bucket credentials or Valkey personal-state keys. APISIX strips caller-supplied identity headers, applies request bounds and preserves request IDs. Services verify access tokens and perform resource authorization, including for internal calls. Private mTLS authenticates gateway and service workloads using distinct identities, CA verification and expected hostnames. Service identities are authorized per RPC. DevOps verifies the APISIX build supports upstream client certificates and verifies upstream trust per route. Avoid any fallback to plaintext.

## Data, events and gRPC

- **Durable writes.** Each owner commits its domain change and an outbox record in one PostgreSQL transaction. Each DB has its own credentials and migrations. The publisher sends the event to Valkey Streams over TLS. The service can acknowledge the durable write while publication is pending. Downstream views handle eventual consistency.
- **Asynchronous processing.** Every cross-service state-change event uses Valkey Streams. Use service-owned producer streams, consumer groups, schema versions and a stable event ID. Envelope fields are `id`, `type`, `version`, `source`, `occurredAt`, `subject`, `requestId` and `data`. Test/publish schemas alongside their feature contracts before integrating consumers. ACK only after the effect and inbox dedup record commit. Reclaim pending messages, retry with backoff and send exhausted work to a service-owned dead-letter stream with alerts and controlled replay.
- **Recovery.** Enable persistence, protect durable streams from cache eviction and retain outbox history for the agreed recovery window. Trim only within replay and consumer recovery bounds. Reconcile consumers and republish from outbox after acknowledged stream loss. Use separate Valkey instances or resource profiles for durable events and disposable cache at deployment if needed. Monitor replication, persistence, stream lag and outbox age.
- **Ephemeral data.** Valkey holds OTP challenge counters, session revocation state, rate limits, one-use socket tickets, presence and latest live location with TTL. Store a live point only while the matching share generation is active. Protect write/stop races with atomic per-share operations. Pub/Sub can fan out ephemeral location updates. A reconnect reads the latest allowed snapshot.
- **Synchronous decisions.** Use gRPC for current group membership, age eligibility, effective rule lookup and event-triggered calls. Authoritative services supply current decisions over private mTLS. Use deadlines and fail closed for unavailable authorization or policy. Retry only bounded reads or writes with stable idempotency IDs. Keep Calls independent of Events. Identity eligibility reads identity data locally and never calls Groups back. Keep REST for clients.
- **Financial integrity.** APIs use decimal strings for integer minor units and basis points for percentages. Use BigInt calculations, deterministic remainder allocation and DB constraints/transactions. Settlement confirmation preserves net-zero balances. Keep the ledger authoritative in PostgreSQL.

Valkey carries interservice events and live data. A synchronous authorization check uses gRPC, a durable domain transaction commits in PostgreSQL, and media bytes stream through their dedicated path. This is the v2 interpretation of routing data through Redis. Using Valkey as the sole transaction store would require a separate durability and consistency design.

| Producer | Representative streams and consumers |
| --- | --- |
| Identity and Rules | `identity.events` with `account.revoked` → Realtime and affected services. `rules.events` with `policy.changed` → active sessions, Realtime and audit. |
| Groups | `groups.events` with `invite.created` and `membership.changed` → Notifications, Locations, Realtime, Calls and admin views as applicable. |
| Media and Expenses | `media.events` with `photo.submitted` → worker and `photo.ready` → Realtime. `expenses.events` with `expense.created` or `settlement.confirmed` → Realtime. |
| Calls and Events | `calls.events` with `call.ringing` or `call.ended` → Notifications and Realtime. `events.events` with `event.reminder_due` or `event.announce_requested` → Notifications. |

Moderation goes to the owning service through authenticated private HTTPS command routes. Identity owns suspension and Groups owns disablement. Both commands take an idempotency key and return the committed state. Admin owns its own records and retries commands using the same key. No internal command paths are exposed on the public gateway.

## Decision records and migration

| ADR | Decision and consequence |
| --- | --- |
| ADR-01 | Use Node.js 24 LTS, strict TypeScript, Fastify, pnpm workspaces, Vitest and PostgreSQL with TypeScript-managed SQL migrations. Pin exact versions and use checked-in OpenAPI as the contract. Node replaces FastAPI, Pydantic, SQLAlchemy/Alembic and pytest in the planned backend. [Node.js release schedule](https://nodejs.org/en/about/previous-releases) |
| ADR-02 | APISIX supplies one public HTTP/WSS entry point and mTLS to private upstreams. Each domain owns an image, contract, data and deployable process. [APISIX upstream mTLS](https://apisix.apache.org/docs/apisix/mtls/) |
| ADR-03 | Valkey is the shared event transport and fast-state store. It is BSD-licensed. Durable transactional records remain in PostgreSQL and file bytes in object storage. Running infrastructure can carry costs. [Valkey introduction](https://valkey.io/topics/introduction/) · [Valkey persistence](https://valkey.io/docs/topics/persistence/) |
| ADR-04 | gRPC is narrowly used for immediate internal decisions. Typed APIs, additive changes and async events let teams build and ship independently. |
| ADR-05 | Keep React web/admin and React Native mobile. Choose an SFU for calls and object storage for processed images. Keep provider adapters for email, push, object storage and calls. |

If Python application code exists elsewhere, first inventory HTTP routes, events, schemas, credentials, jobs and existing data. Capture compatibility tests from the running version. Port one domain at a time behind APISIX, start with a contract-compatible service, rehearse data migration and reconcile record counts and invariants. Give each durable domain a single writer during cutover. Use additive migrations and define a rollback point before any incompatible write. For the supplied documentation-only workspace, start from the contracts and TypeScript template.

## Threat model

| Trust boundary and threat | Controls and planned checks |
| --- | --- |
| Internet → edge, credential and invite abuse | Uniform OTP responses, bounded guesses, short expiry, hashed secrets, scoped invite binding, key rotation, rate limits and request redaction. Verify reused credentials and wrong-recipient invites fail. |
| Edge → service, bypass and forged identity | Private networking, mTLS with workload identity, service-side token verification and request-level group/admin scope checks. Check direct routes are unreachable and invalid workload certificates rejected. |
| Service → service or event consumers, stale permissions and replay | Current checks on protected actions, deny on policy or authorization errors, ACLs on streams/RPCs, stable event IDs and rechecks before sensitive fan-out. Test removal, suspension, policy changes and duplicate deliveries. |
| Device → location or photo data, disclosure and malicious uploads | Explicit permission, expiry, no trails, access control on read/download, sandboxed media worker with byte and pixel bounds, EXIF stripping and private storage. Avoid coordinates and tokens in logs and general event streams. |
| Ledger and admin, tampering and overreach | Exact amounts, constraints, repeat-safe settlement, scoped admin MFA, mandatory moderation reasons and append-only audit. Test cross-scope attempts, conflicting updates and restore reconciliation. |
| User → room, harassment and unauthorized join | Bind short-lived room grants to member/call, validate provider callbacks, disconnect removed users, enforce caps and support user reports. Include mute, dismissal and expired grants in acceptance. |
| Runtime and storage, component or data loss | Least-privilege secrets, health and readiness probes, encrypted backups, outbox replay, monitored queues and restore drills. DevOps validates recovery while feature owners reconcile domain invariants. |
