# CircleUp architecture and delivery baseline

## Service ownership and ports

APISIX exposes HTTPS/WSS on 443 and forwards to private feature listeners using mTLS. Each deployable service owns its database, policy validation, policy history and outbox. Each feature owner builds backend, web/mobile screens, migrations, Docker image and tests.

| Service | Owner | HTTPS | Private gRPC | Owned policy |
| --- | --- | --- | --- | --- |
| Identity | Nandha | 8101 | 9101 | Registration ages and account eligibility |
| Groups | Pavi | 8102 | 9102 | Size limits, join ages and group availability |
| Realtime | Nandha | 8104 | — | Ticket lifetime, subscriptions and replay |
| Location | Pavi | 8105 | — | Consent, enabled flag, share duration and pin expiry |
| Media and worker | Mohan | 8106 | — | Image size, format, pixel bounds and group quota |
| Notifications | Niviya | 8107 | — | Delivery retries and recipient preferences |
| Expenses | Mohan | 8108 | — | Currency, exact allocations and feature availability |
| Calls | Nandha | 8109 | 9109 | Participant cap, duration and feature availability |
| Events | Niviya | 8110 | — | Reminder scheduling and feature availability |
| Admin | Niviya | 8111 | 9111 | Moderation scope and audit retention |

Ports 8103 and 9103 are retired from the design. Six APIs plus the Media worker deliver Stage A. Expenses, Calls, Events and full Admin moderation complete Stage B. The starter inventory, gateway mapping and CI matrix now exclude the retired Rules runtime. The owner-specific business policy endpoints are contracts to implement in each service.

## Communication and policy edits

The admin UI calls GET/PUT /v1/admin/policies/{domain} on APISIX. APISIX routes each explicit domain path to its owner. Identity, Groups, Location and Media implement these endpoints in Stage A. Their policies and audits live in their own databases. Region and organization overrides resolve per key before the global fallback. Each owner validates effective ranges, admin scope and expectedVersion before committing policy, audit and outbox in one transaction. Unrelated service policies can be edited independently.

For example, changing maximum image bytes reaches Media directly. Media validates the limit, stores it and enforces it at reservation and upload completion. Lowering quota blocks new reservations until usage fits. An already approved photo remains readable to authorized members. Location stops affected shares when its enabled flag turns off. A failed edit stays visible on the corresponding domain panel and can be retried without repeating successful edits elsewhere.

Groups owns join-age policy and sends age bounds to Identity's CheckJoinEligibility over private mTLS. Identity reads DOB locally and returns a decision tagged with the requested policy version. Groups checks capacity inside its own locked transaction. Media and Location call Groups' CheckMembership before protected actions. Media asks Admin's RecordPhotoPreview before it shows a reported photo to an admin. Feature owners validate authorization at each request. Suspension and membership events revoke active sockets and shares. gRPC deadlines return an unavailable response if a required decision cannot be obtained.

Each producer uses its own Valkey stream. policy.changed includes the producer identity and revision. Consumers invalidate affected views and reload the owner when authorized. Avoid cross-service database access. Durable PostgreSQL writes include an outbox. Consumers commit deduplication before ACK, reclaim pending messages and dead-letter exhausted retries. Valkey also holds disposable latest points, single-use tickets and replay buffers. Persist durable events separately from evictable cache when deploying.

## Technology and Docker

Node.js 24, strict TypeScript, Fastify, pnpm, PostgreSQL and SQL migrations support the backend. OpenAPI and protobuf define client and private contracts. React powers web/admin and React Native with Expo powers mobile. Valkey Streams handles asynchronous events. Private object storage holds photos. LiveKit and TURN carry encrypted call media. CI uses GitHub Actions, lint, type checks, contracts, tests and image builds.

Each feature folder has one Dockerfile built from the root context and a non-root runtime. Mount the workload key, certificate and CA read-only. Expose its private listener only. Run Media's worker as a separate process/container using the Media image and its own worker command. Add domain-aware readiness, migrations as one-off jobs, graceful shutdown and environment configuration as features are implemented. APISIX management 9180, PostgreSQL 5432, TLS Valkey 6379 and object storage 9000 stay private. Local web/admin use 5173/5174 and fixtures use 17880. DevOps owns infrastructure, certificates, APISIX configuration, deployments and restore drills. The team owns Dockerfiles and CI.

## Security, data and failures

Use email OTP for sign-in and verified phone binding for phone invites. Admin requires MFA and scoped authorization. Store code and token secrets hashed, bound attempts and redact personal information. Keep live coordinates out of audit events and durable history. Strip photo metadata and bound decoded pixels. Ledger amounts use integer minor units with exact sum and net-zero invariants. Design backward-compatible event/schema migrations and record rollback prerequisites.
