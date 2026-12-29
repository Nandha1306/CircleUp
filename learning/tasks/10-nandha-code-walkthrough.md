# Nandha: complete code walkthrough

[Task index](README.md) · [Previous: Cross-domain policy and gateway closeout](09-policy-closeout.md) · [Next: Task index](README.md)

This is a presentation path for the areas the repository ownership table assigns to Nandha: shared server setup, scripts and CI, Identity (port 8101), and Realtime (port 8104). That table is an ownership map, not proof that a particular GitHub account authored every line. A local history lookup for `Nandha1311` returned no exact author match. Explain the features and source you understand, and describe team ownership separately from commit authorship.

The repository has many services. This lesson goes deep on Identity and Realtime, then shows how startup, shared server code, scripts and CI connect. Keep [the Nandha task lessons](01-nandha.md), [Identity course](../services/identity/README.md), [Realtime course](../services/realtime/README.md), [shared event lessons](../shared/README.md), and [integration evidence](05-integration.md) open beside it. They contain more individual API and failure-case detail.

## 1. Project map and startup

CircleUp is a pnpm workspace. A workspace is a set of related packages and applications installed and checked together. The root `package.json` is the command menu; it does not itself implement the product. Node runs TypeScript through `tsx` for local service commands. Vite starts the browser apps; Expo starts mobile development. Fastify hosts HTTP endpoints. PostgreSQL stores durable account/domain state; Valkey (Redis-compatible) stores short-lived tickets and event streams. gRPC connects private service interfaces. APISIX is the external gateway in integrated mode.

| Folder | Purpose | How to describe it |
| --- | --- | --- |
| `apps/web`, `apps/admin`, `apps/mobile` | Member web, admin web and Expo clients | Screens and client-side interaction; API details live in clients and services |
| `services/identity` | OTP, accounts, sessions, profiles, eligibility and account administration | Owns private identity data and HTTP routes on 8101, plus private eligibility gRPC |
| `services/realtime` | Socket tickets, WebSocket admission, membership checks, replay and revocation projection | Owns realtime transport and its projection on 8104 |
| `services/groups`, `location`, `events`, `expenses`, `media`, `notifications`, `calls`, `admin` | Feature/domain services | Each owns its own business rules and persistence boundary |
| `packages/server` | Shared Fastify construction, health/readiness, TLS and shutdown | Common runtime behavior; feature handlers remain in their service |
| `packages/events` | Shared event contracts and transport helpers | Durable cross-service event plumbing |
| `packages/member-auth`, `packages/realtime-client` | Shared request authentication and client-side socket/replay code | Reused security and reconnect behavior |
| `packages/*-ui`, `packages/browser` | Shared screens, state/controllers and browser helpers | UI/client reuse |
| `scripts/` | Local launcher, setup, migration helpers, mock API and verification tools | Developer operations, not the production feature API |
| `tests/` | Unit, database, integration, browser and contract checks | Verification has different dependency requirements by test group |
| `docs v2/` | API, protobuf, event contracts and planning/evidence | Contract source and project records; inspect current versions |
| `learning/` | Beginner explanations and task-by-task walkthroughs | Teaching material; source code is authoritative |
| `.github/workflows/` | CI workflow definitions | Automated checks/builds run on configured GitHub events |
| `gateway/` | APISIX local configuration and gateway guide | Routes public traffic to internal services |

### Root commands

Use Node 24 and pnpm 10.28.2. The common setup/check sequence is:

```powershell
npm install --global pnpm@10.28.2
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs lint, type checks, contract validation, Vitest and browser production builds. A successful command is evidence for that checkout and its configured dependencies, not evidence of a deployed production system.

| Command | Purpose |
| --- | --- |
| `pnpm web` / `pnpm web:member` | Vite member web on port 5173 (the latter selects member mode) |
| `pnpm admin` | Vite admin app on 5174 |
| `pnpm mobile` | Expo development server |
| `pnpm mock` | Example-backed stateless API on 17880; mutations are not persisted |
| `pnpm dev identity` | Start Identity through the service selector after configuring dependencies |
| `pnpm dev realtime` | Start Realtime through the service selector |
| `pnpm identity:setup`, `pnpm identity:migrate`, `pnpm identity:demo` | Identity local configuration/database/demo setup; read its service guide first |
| `pnpm identity:publish`, `pnpm realtime:consume`, `pnpm realtime:groups` | Separate background event workers; not HTTP servers |
| `pnpm local:up` / `pnpm local:down` | Start/stop the local integrated demo at localhost:5175; Docker required |
| `pnpm integration:verify` | Integrated actual-service, gateway and browser acceptance; Docker/browser runtime required |
| `pnpm gateway:setup`, `pnpm gateway:up`, `pnpm gateway:down`, `pnpm gateway:test` | Prepare and run/test local APISIX; follow gateway guide |

Do not start only the app and assume all providers exist. An Identity server needs its database, secrets, origins and private gRPC TLS configuration. Realtime needs ticket storage, replay/revocation persistence and private dependencies. Service-specific README setup sections document the environment variables and local certificate steps. Never paste real secrets into a demo or commit them.

### How startup reaches a listening server

The root command `pnpm dev <service>` enters `scripts/start.ts`. It reads the explicit inventory in `packages/service-inventory.json`, rejects unknown service names, marks the process as local, then imports that service’s `src/server.ts`. Dynamic import means the selected server module is evaluated and its top-level startup code runs. For a concrete example, Identity’s `server.ts` builds the PostgreSQL pool, calls `startIdentity(pool)` to validate/configure providers and start private eligibility gRPC, passes `register(app, dependencies)` into `createService`, then listens on 8101. Signal handlers close Fastify, which closes gRPC and the pool.

```ts
// services/identity/src/server.ts (startup outline)
const pool = createIdentityPool();
let providers: Awaited<ReturnType<typeof startIdentity>> | undefined;

try {
  providers = await startIdentity(pool);
  const dependencies = providers.dependencies;
  const app = createService('identity', app => register(app, dependencies));

  app.addHook('onClose', async () => {
    providers?.listener.server.forceShutdown();
    await pool.end();
  });

  await app.listen({
    port: 8101,
    host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0',
  });
} catch {
  providers?.listener.server.forceShutdown();
  await pool.end();
  throw new Error('Identity startup failed. Check private runtime configuration and dependencies.');
}
```

`Awaited<ReturnType<typeof startIdentity>>` asks TypeScript for the promise’s resolved value type. The pool is created once and passed to repositories, so route handlers share the configured database pool. Startup validates dependencies before opening the HTTP port. On failure, cleanup closes resources before reporting a safe configuration error.

The shared `packages/server/index.ts` function `createService(name, register, readinessCheck?)` creates Fastify. Its `serverFactory(handler)` selects the underlying HTTP/HTTPS server: local mode can use HTTP or local TLS; outside local mode it creates an HTTPS server requiring a client certificate signed by the configured CA (mutual TLS, or mTLS). `createService` does not bind a network port. Its argument named `register` is a callback that receives the Fastify app and installs feature routes; `app.register(...)` is Fastify’s separate plugin API. The service’s later `app.listen({ port, host })` binds the port, using loopback for local mode. `createService` registers `/healthz` for process liveness and `/readyz` for dependency readiness. `start(...)` additionally listens and arranges SIGINT/SIGTERM shutdown; some services use custom server startup because they also run gRPC or WebSockets.

Explain the distinction: `healthz` means “the process answered”; `readyz` means “the configured readiness checks passed.” A process can be alive but unable to serve requests because PostgreSQL or Valkey is unavailable.

`scripts/local/app.mts` is a separate integrated demo launcher. It prepares local certificates/configuration, starts backing containers and services, and serves a local dashboard. Local fixture modes (fake OTP mailbox, disk media, demo accounts) are conveniences, not production providers. The mock server in `scripts/mock.mjs` only returns contract examples and does not run these business services.

## 2. Identity: route boundary and request/response flow

Identity’s HTTP boundary is `services/identity/src/routes.ts`. `register(app, dependencies)` installs cookie support, no-store headers, credentialed CORS for configured web origins, and route handlers. The `dependencies` interface is explicit dependency injection: routes receive service objects rather than importing database implementations directly. This keeps HTTP parsing/response mapping separate from business rules and lets tests provide controlled providers. If an optional provider is absent, the corresponding route returns a controlled 503.

The usual flow is:

```text
browser/app -> APISIX or local proxy -> Fastify route -> schema/input checks
            -> Identity service -> repository/transaction -> PostgreSQL
            -> HTTP status, JSON body, and/or secure cookie -> client
```

An HTTP handler reads `request.body`, `request.params`, `request.query` and `request.headers`. Fastify validates schemas where configured. The handler calls the service and sends/returns its result. The repository performs SQL. Errors are translated into safe status/code responses at the HTTP edge. Do not say the browser talks directly to PostgreSQL.

### Main authentication endpoints

| Request | Main input | Success response | Purpose |
| --- | --- | --- | --- |
| `POST /v1/auth/otp/request` | JSON email | `202`, `{ "accepted": true }` | Request an email code without exposing delivery/account details |
| `POST /v1/auth/otp/verify` | Email and code | Session response/cookie after successful registration/login | Validate the one-time code and create the account/session flow |
| `POST /v1/auth/session/refresh` | Refresh cookie | Rotated session response/cookie | Rotate the refresh credential for the existing login |
| `DELETE /v1/auth/session` | Access cookie for web or Bearer token for mobile | `204`; clear web cookie and revoke current session | Sign out and invalidate the server-side session |
| `GET /v1/auth/profile` | Authenticated access credential | Current profile JSON | Read profile for the signed-in account |
| `GET /v1/auth/export` | Authenticated access credential | User data export | Privacy export |
| `GET /v1/auth/deletion` | Authenticated access credential | Current deletion status | Read deletion lifecycle |
| `POST /v1/auth/deletion` | Fresh email code | Schedule deletion in seven days and sign out everywhere | Start account deletion |
| `DELETE /v1/auth/deletion` | Authenticated access credential | `204` | Cancel a scheduled deletion during its waiting period |

The exact response schema and error codes live in `services/identity/src/routes.ts`, `http-schemas.ts`, and the current OpenAPI document. Verify returns the configured session transport when real sessions are enabled; the no-session fixture mode returns its registration result shape. The following prose focuses on execution order, so check those sources before quoting a field list in a presentation.

### OTP request: full flow

1. The client sends `POST /v1/auth/otp/request` with the email in JSON. The route schema checks the shape; the `onRequest` hook marks auth paths `Cache-Control: no-store` so a proxy/browser does not cache sensitive responses.
2. The route creates or calls `RequestEmailOtp`. Its `request(email)` calls `registration.issue`/OTP issuance first. The registration component normalizes and validates email and applies challenge/cooldown rules.
3. If issuance says “not issued,” the method immediately returns a safe reason/retry interval. It does not call the delivery provider.
4. If issued, it calls `delivery.send` with the recipient, code and expiry. A successful response deliberately contains no plaintext code.
5. Delivery failure returns `DELIVERY_FAILED`. The challenge/cooldown remains because a provider may have accepted the message before an error reached us; retrying blindly could send duplicate codes.
6. The HTTP route responds `202` with `{ accepted: true }`, avoiding account-enumeration details. Development fake mailbox is a fixture; real email requires configured provider credentials.

`async` means the method returns a Promise. `await` pauses that method until I/O settles. A `try/catch` handles provider failures. The method is orchestration: OTP policy and persistence live in registration/OTP components, while delivery is an interface-backed provider.

### Verify, register, and issue a session

`POST /v1/auth/otp/verify` follows the same boundary pattern: validate the request, ask registration to verify the code, then use the session factory/service to create credentials and return them using the configured transport. Registration code is one-time, time-bounded, and tied to a normalized email. The repository uses a transaction for durable account/session-related writes so partial completion does not leave an inconsistent account. Follow [registration service](../../services/identity/src/registration/service.ts), [registration repository](../../services/identity/src/registration/repository.ts), [session service](../../services/identity/src/sessions/service.ts), and [session transport](../../services/identity/src/sessions/transport.ts) in that order.

Here is the actual orchestration method that sits between HTTP and delivery:

```ts
async request(email: string): Promise<RequestEmailOtpResult> {
  const issued = await this.otp.issue(email);
  if (!issued.issued) {
    return { sent: false, reason: issued.reason, retryAfterMs: issued.retryAfterMs };
  }

  try {
    await this.delivery.send({
      deliveryId: issued.deliveryId,
      recipient: email.trim(),
      code: issued.code,
      expiresAt: issued.expiresAt,
    });
    return { sent: true };
  } catch {
    return { sent: false, reason: 'DELIVERY_FAILED' };
  }
}
```

`OtpIssuer` and `OtpDelivery` are interfaces, so durable/local issuers and fake/real mail providers can implement the same calls. The output union type limits possible outcomes. The route maps cooldown to 429 and adds `Retry-After`; provider failure maps to 503. It does not leak the issued code. This exact method is in [request-email-otp.ts](../../services/identity/src/request-email-otp.ts).

Access and refresh credentials serve different jobs. Access credentials are short-lived request identity; refresh credentials continue a login and are rotated. For web, session transport can use secure HTTP-only cookies so browser JavaScript cannot read the refresh secret. Identity does not return date of birth as a substitute for an eligibility answer. Age/join checks happen inside Identity and expose a decision to authorized services through private gRPC.

### Refresh and logout: important edge case

`SessionService.refresh` validates the refresh token, finds the session family in the repository, checks expiry/revocation, then rotates the credential and saves the new hash/state. The server stores durable session state; replaying a previously rotated token is generally a signal to revoke the session family. There is a narrow 30-second lost-response retry exception: when a retry arrives and the replacement was never used, the service creates a fresh replacement and voids the unused replacement before storing the fresh one. If an attacker already used the replacement, the request no longer qualifies for retry and the family is revoked. Therefore do not claim every reuse immediately revokes the family, or that the retry simply returns the same token. This protects a client from a dropped response while ensuring an intercepted replacement cannot remain valid.

The route accepts refresh credentials from a web cookie or a mobile `refreshToken` body field, according to the client context. Success is mapped with `sendSession`; a web 401 clears the session cookie. Logout is `DELETE /v1/auth/session`; it requires the access credential (web cookie or mobile Bearer token), calls `sessions.logout`, clears the web cookie and returns `204`. It does not take the refresh cookie as its logout credential.

Logout revokes the session server-side and clears the browser cookie with matching cookie options. Clearing only a client cookie would leave a stolen credential usable; revoking only on server without clearing the cookie would cause a confusing repeated failure on the next request.

### Identity route map beyond login

These endpoints are in the Identity route module; read their deeper lessons for exact authorization and payload details.

| Area | Route family | Main code and lesson |
| --- | --- | --- |
| Admin users/moderation | `/v1/admin/users`, `/names`, `/:userId/moderation`, `/v1/admin/totals/accounts` | `admin.ts`, `admin-users.ts`; [admin users](../services/identity/17-admin-users.md) |
| Teacher accounts | `/v1/admin/teachers` | `teachers.ts`; [teacher accounts](../services/identity/16-teacher-accounts.md) |
| Scoped Identity policies | `/v1/admin/policies/identity...` | `policies.ts`; [scoped policy](../services/identity/13-scoped-policy.md) |
| Profile/export/deletion | `GET/PATCH /v1/auth/profile`, `GET /export`, `GET/POST/DELETE /deletion` | `profile.ts`, `export.ts`, `deletions.ts`; [identity closeout](07-identity-closeout.md) and [privacy flows](../shared/03-download-my-data.md), [account deletion](../shared/04-delete-my-account.md) |
| Guardians/parent links | `/v1/auth/guardianship...` plus admin operations | `guardians/routes.ts`, `guardians/service.ts`, `guardians/repository.ts`; [parent linking](../services/identity/15-parent-linking-screens.md) |
| Private age/join eligibility | gRPC, not a member public route | `eligibility/service.ts`, `eligibility/server.ts`; [join eligibility](../services/identity/08-join-eligibility.md) |

Admin routes first parse the Bearer credential, authorize the administrator and scope, and then call the corresponding service. `assertProperties` rejects unknown JSON keys before Fastify’s default validator can silently strip them. That makes typoed or extra fields visible as a 400 instead of quietly changing what the caller meant. Some writes accept idempotency keys so safe retries do not repeat a moderation action.

## 3. Identity: data, security, and private service calls

`services/identity/src/bootstrap.ts` composes concrete implementations: PostgreSQL registration repository + `RegistrationService`, OTP delivery provider, token configuration + `SessionService` + `SessionRepository`, guardian service, deletion service, admin/profile/policy/teacher services, and the eligibility gRPC listener. “Composition” means selecting real adapters and connecting them at startup. The route file receives the composed dependency object.

Identity’s private eligibility gRPC exists so another service can ask a narrow question (for example whether a member may join an age-restricted group) without receiving raw birthdate. gRPC uses a protobuf contract (`docs v2/internal.proto`) and a typed request/reply transport. mTLS checks the caller certificate; an explicit certificate fingerprint further authorizes the known workload. This is a service-to-service boundary, distinct from a user’s HTTP Bearer token.

The account data model stays behind Identity. Other services should rely on the returned decision and minimum necessary claims. For an answer, say: “Identity owns the private DOB and computes eligibility; the caller receives a decision over the private, certificate-protected gRPC interface.”

OTP security has separate layers: request limits/cooldowns reduce abuse; OTP storage uses a keyed digest rather than storing a usable plaintext code; code comparison/expiry determines acceptance; delivery is provider-backed; no-store headers avoid caching; request logs redact credentials. Session security adds signature verification, issuer/audience/key checks, refresh rotation, revocation and secure cookie transport. Each layer addresses a different failure.

## 4. Realtime: ticket request and socket protocol

Realtime is two transports: ordinary HTTP mints a short-lived one-use ticket, then a WebSocket carries live frames. The browser first requests a ticket with its login credential, then opens the socket and sends an `authenticate` frame. User access tokens do not go in the socket URL (URLs are often logged or copied). The socket ticket is short lived and consumed once.

### HTTP ticket route

`POST /v1/realtime/tickets` is the credential-minting HTTP route. It accepts no body and no query parameters. `X-CircleUp-Client: web` must pair with the configured web Origin; `X-CircleUp-Client: mobile` must have no Origin. Cookies are rejected; both clients send a Bearer access token. The route verifies the credential, rate-limits both IP and actor, then calls `TicketService.issue(actor)`. Success is `201` with the ticket result and `Cache-Control: no-store`/`Pragma: no-cache`. The browser’s CORS preflight is `OPTIONS /v1/realtime/tickets`, answered `204` only for the configured exact web origin.

The route’s Fastify error handler produces `application/problem+json` with `type`, `title`, `status`, `code`, and `requestId`. Validation/oversized/unsupported input maps to 400; explicit `RealtimeError` keeps its status; unexpected provider failures become a generic 503. This avoids returning internal stack traces/provider details.

Ticket lifecycle:

```text
HTTP Bearer credential -> ActorVerifier -> TicketService.issue
 -> generate random ticket -> store SHA-256(ticket) key with TTL and NX
 -> respond with raw ticket once
WebSocket authenticate frame -> TicketService.consume -> atomic GETDEL
 -> actor/session checks -> authenticated frame
```

`ValkeyTickets` requires `rediss://` except an explicit non-production loopback fixture. `save` uses `SET ... PX ... NX`: expiry bounds lifetime; `NX` prevents replacing a ticket key. The database/Valkey key uses the SHA-256 digest, so a key listing does not reveal a usable ticket. `GETDEL` is atomic, meaning if two socket connections race with the same ticket, only one receives the stored value. Validation checks actor/session IDs and expiry after parsing the JSON record.

### Socket and frame flow

`GET /v1/realtime/socket` upgrades to WebSocket. Before accepting, the server rejects query parameters, wrong Origin and connections past its configured cap. Payloads are bounded to 4096 bytes and compression is disabled. A new `SocketConnection` installs message/close/error listeners immediately, starts an authentication deadline and heartbeat. The listener-before-await order prevents a client frame arriving during provider I/O from being lost.

First client frame:

```json
{"type":"authenticate","ticket":"<one-use-ticket>"}
```

After ticket consumption and session validation, server sends `{"type":"authenticated"}`. The actor’s session expiry sets a timer to close the connection. If the deadline passes before authentication, it closes with an auth timeout. Thereafter the client sends `subscribe`/`unsubscribe` frames with a group UUID and optional event cursor. The server validates the frame, calls `MembershipProvider` for each subscription/replay, and sends group updates only for authorized membership. A ticket authenticates the connection; it does not grant every group.

Frames are parsed by `frame(...)`; unknown properties/types, malformed IDs, binary data, oversize messages and queue overload are rejected. A promise chain serializes async frame handling to preserve order. The queue is capped (eight pending frames), preventing a slow provider from creating unbounded memory growth. The server sends periodic heartbeats and clears timers/listeners on close.

### Replay and gap recovery

The client keeps a cursor per group (a cursor is the last event position it has applied). On reconnect, it subscribes with that cursor. Realtime checks membership again, then asks the replay store for later retained events. If the cursor is too old or history has a gap, the server/client requests an authorized snapshot instead of pretending the stale screen is current. The client applies frames in order and advances its cursor only after applying the event. This is why the live event is a hint to update a view, not a replacement for the domain API’s authorization.

The cursor map is keyed by group so activity in one group does not overwrite another group’s progress. Snapshot reload provides recovery when retention has expired. See [Realtime replay server](../services/realtime/06-replay-server-code-and-logic.md), [client reconnect](../services/realtime/07-reconnect-client-code-and-logic.md), and [policy invalidation](../services/realtime/12-policy-invalidation.md) for exact event and state transitions.

## 5. Realtime: event ingestion and revocation

Realtime’s event workers are separate processes from the HTTP/socket server. Domain services write business data and an outbox record in the same database transaction. A publisher later sends the event to the stream and marks the outbox row published. If it crashes after sending but before recording success, it may publish again. Stable event IDs plus consumer receipts make applying a duplicate safe. Do not describe this as exactly-once network delivery; it is at-least-once delivery with idempotent processing.

The Realtime consumer validates event shape and identity and records revocation events in its own PostgreSQL projection. A separate group-feed worker consumes applicable domain events and writes ordered group changes to replay storage. The socket checks the session/projection when authenticating and during the connection lifecycle, so sign-out or account/session revocation can stop a live socket. Realtime does not reach into Identity’s private session tables; it consumes a narrowly scoped event/projection boundary.

| Piece | File to open | What it does |
| --- | --- | --- |
| Outbox publisher | `services/identity/src/events/publisher.ts` | Claim → publish → mark; retry uncertain outcomes with original event ID |
| Event contracts/stream | `packages/events/` | Shared schema and Valkey stream helpers |
| Realtime consumer | `services/realtime/src/events/consumer.ts`, `events/worker.ts` | Validate and apply event, persist receipt/projection |
| Group feed worker | `services/realtime/src/group-feed-worker.ts`, `group-feed.ts` | Build and publish ordered group feed entries |
| Replay store | `services/realtime/src/replay.ts` | Store/read bounded event history and cursors |
| Client | `packages/realtime-client/client.ts` | Connect, authenticate, subscribe, reconnect, replay/snapshot recovery |

## 6. Shared code, CI and explaining boundaries

When asked “why put that in `packages/server`?”, explain that TLS setup, health checks and signal handling are common runtime concerns. Keeping them shared avoids every service implementing its own slightly different transport policy. When asked “why is route code thin?”, explain that HTTP validation and response translation belong at the edge; business policy belongs in service classes, and SQL belongs in repositories.

When asked about CI, open `.github/workflows/ci.yml`. The workflow installs the locked workspace, then runs checks/builds and service image builds for configured pushes/pull requests. `pnpm check` is the local equivalent for lint/type/contracts/tests/build, while image and integration jobs have extra Docker/browser requirements. The YAML workflow defines automation; it does not prove an action succeeded. Quote a run/result only after inspecting actual CI evidence.

Useful boundary phrases:

- “The route parses and validates the request, then delegates. It does not own SQL.”
- “The service applies a business rule and calls a repository/provider through an interface.”
- “The repository owns the database query/transaction and returns domain data.”
- “The HTTP response is mapped at the route boundary; error details are safe and stable.”
- “The local mailbox/mock/example response is fixture behavior; configured providers and integrated tests are separate evidence.”
- “A private gRPC call uses a workload identity boundary; the member API uses user credentials.”

## 7. Presentation rehearsal

For any method, explain input → action → reason → output. Example: “The ticket route receives the member’s access credential. It verifies the actor, rate-limits that actor, and stores a short-lived digest-keyed ticket. Then it returns the raw ticket once. The WebSocket consumes it atomically, so a copied ticket cannot start two connections.”

Trace these three stories without notes:

1. **Login:** OTP request → cooldown/issue → delivery → verify → registration → session cookie/response → authenticated profile request.
2. **Session safety:** refresh cookie → validate/rotate in session repository → new credential; explain the 30-second lost-response retry exception and later replay revocation; logout revokes and clears cookie.
3. **Live updates:** HTTP ticket → one-use Valkey consume → socket authenticate → subscribe → fresh membership check → replay from cursor or snapshot → event invalidation/revocation.

Then answer:

- What starts the service, and when does it bind its port?
- What is the difference between `/healthz` and `/readyz`?
- Which data remains private to Identity?
- Why does the socket need a ticket instead of a token in its URL?
- Why does subscribing re-check membership after authentication?
- What happens if an event is published but the publisher crashes before marking it done?
- Which local behavior is a fixture, and which verification used actual services?
- Which files prove the answer you just gave?

If unsure about a field or status, open the route and schema instead of guessing. A clear explanation of the actual source is stronger than claiming the full team project as personal authorship.

## 8. Deep trace: a new member signs in

Read this section beside [registration/service.ts](../../services/identity/src/registration/service.ts). This is the current implemented flow, rather than a proposed design.

Suppose a new member first sends this JSON to `POST /v1/auth/otp/request`:

```json
{ "email": "nandha@example.test" }
```

The successful HTTP response is `202` with `{ "accepted": true }`. That means the delivery operation reported success. It does not mean an account has already been created. An `@example.test` address illustrates local fixture delivery; it is not evidence of a real email reaching a real inbox.

The current default OTP settings in [otp-rules.ts](../../services/identity/src/otp-rules.ts) are five minutes of validity, five attempts, and sixty seconds between sends. An issued challenge stores a keyed digest, expiry, resend deadline, attempt count and consumption state. The usable digits go to the delivery provider, not the public request response.

After receiving the code, a new member supplies their registration profile:

```json
{
  "email": "nandha@example.test",
  "code": "123456",
  "profile": {
    "displayName": "Nandha",
    "dateOfBirth": "2000-06-15",
    "region": "IN",
    "consentVersion": "v1"
  }
}
```

`123456` is an illustrative placeholder, not a permanent demo credential. Send the actually issued code to `POST /v1/auth/otp/verify`. A browser must also send the trusted Origin and `X-CircleUp-Client: web`; mobile uses `X-CircleUp-Client: mobile` with no browser Origin or session cookies. The date must satisfy the currently resolved registration policy. Existing accounts do not need to submit a new signup profile on every login.

The HTTP handler delegates with this source block:

```ts
const result = await dependencies.registration.verify(
  request.body.email,
  request.body.code,
  request.body.profile,
  dependencies.session,
);

return client ? sendSession(reply, result, client) : result;
```

The first three arguments are incoming data. The fourth is a function supplied at startup. It lets registration create the session on its already-open database transaction. The ternary expression `condition ? first : second` chooses the session transport when a real client context is configured, or the fixture result otherwise.

Inside `RegistrationService.verify`, follow this order:

1. `emailKey(email)` derives the consistent email identity used for lookup and locking.
2. `repository.transaction(key, ...)` opens the database transaction and serializes work for that email.
3. `otp.timestamp()` supplies the trusted current time. `findChallenge(key)` loads the current challenge.
4. `otp.verify(key, code, challenge)` checks the submitted code and challenge state.
5. On failure, `saveAttempts` persists an increased failure count when needed. The callback returns `undefined`, allowing that update to commit. Only after the transaction returns does the outer method throw `INVALID_OTP`.
6. On success, `findAccount(key)` decides whether this is an existing member or a new signup.
7. New signup calls `requireProfile`, reads the registration policy for the region, and calls `checkRegistrationAge`. An invalid date is rejected with 400; a disallowed age is rejected with 403.
8. New signup creates an account UUID and calls `insertAccount` with profile, time and policy version.
9. The supplied `session` function invokes `SessionService.create` using the same transaction writer.
10. The result is checked, then `consumeChallenge(key)` marks the OTP used.
11. The transaction commits. Only then can the route return credentials to the client.

This source block explains the important commit-before-error rule:

```ts
if (!decision.verified) {
  if (challenge && challenge.failedAttempts !== failuresBefore) {
    await transaction.saveAttempts(key, challenge.failedAttempts);
  }

  // Returning commits wrong attempts; throwing here would undo them.
  return undefined;
}
```

A transaction groups writes into one all-or-nothing unit. Throwing from this transaction callback causes rollback. Therefore a wrong-code error must be thrown after saving and committing its failure count. Otherwise a user could keep submitting wrong codes without the database remembering the attempts.

The success path has a different requirement: if account insertion, session storage or token signing fails, signup must roll back. An account must not be committed halfway through this operation, and a code must not be consumed before the login can be created successfully.

The repository maps domain methods to SQL. For example, its actual consumption query is:

```ts
await this.client.query('UPDATE identity.email_challenges SET consumed=true WHERE email=$1', [
  email,
]);
```

`$1` is a parameter placeholder. The email is supplied separately in the values array, rather than concatenated into SQL. `this.client` is the transaction's existing connection: using a different pooled connection here would break the all-or-nothing boundary.

## 9. Deep trace: credentials, socket access and reliable events

### Session creation and transport

`SessionService.create(account, writer)` generates a session ID and absolute expiry, creates a random refresh credential, signs the access token, reads parent-approval facts, and writes the session and refresh digest through the provided writer. The refresh plaintext is returned for delivery; the repository stores its digest. A waiting teen can receive `accountState: 'WAITING_FOR_PARENT'` rather than unrestricted member access.

The current HTTP session response selects these fields explicitly:

```ts
const publicResult = {
  accessToken: result.accessToken,
  expiresIn: result.expiresIn,
  tokenType: result.tokenType,
  ...(result.accountState ? { accountState: result.accountState } : {}),
};

if (client === 'mobile') {
  return { ...publicResult, refreshToken: result.refreshToken };
}
```

`...object` copies that object's properties into another object. Here the conditional spread adds `accountState` only when present. The mobile branch additionally returns its refresh token. The web branch sets `circleup_access` and `circleup_refresh` cookies and returns `publicResult`, so browser JSON currently contains the access token but excludes the refresh token.

Both browser cookies use `Secure`, `HttpOnly`, and `SameSite=Strict`. Their paths differ: access uses `/v1`, refresh uses `/v1/auth/session`. `HttpOnly` prevents JavaScript reading the cookie; it does not prevent the browser sending it on permitted requests. Exact Origin and client-context checks provide additional request protection.

For a protected request, token signature verification is only the first step. `SessionService.authenticate` also uses `liveIdentity` to check the stored login still exists, is unrevoked, is unexpired, and matches the token's account/email identity. Other services use shared member authentication and the private Identity session-status RPC rather than reading Identity's tables directly.

### One-use ticket implementation

The actual core of `TicketService.issue(actor)` is:

```ts
await this.active(actor);
const ticket = randomBytes(32).toString('base64url');
const expiresAt = Math.min(actor.expiresAt, Date.now() + this.lifetimeMs);

if (!await this.storage.save(ticket, { ...actor, ticketExpiresAt: expiresAt })) {
  throw new RealtimeError(503, 'DEPENDENCY_UNAVAILABLE');
}

return { ticket, expiresAt: new Date(expiresAt).toISOString() };
```

The default ticket lifetime is thirty seconds. `Math.min` prevents it outliving the access credential that authorized it. The random value is encoded as a URL-safe string, but it is sent in an authentication frame, not a socket URL. If storage fails, issuance returns an error; it must not return a ticket that no socket can consume.

After `authenticate`, a client can send an illustrative frame like:

```json
{
  "type": "subscribe",
  "groupId": "11111111-1111-4111-8111-111111111111"
}
```

Use a real group ID from your authenticated member's group list. `SocketConnection.handle` checks `tickets.active(actor)` and then `membership.check(groupId, actor.userId)`. The returned membership must be active, have an allowed role, allow group features, and provide a valid revision. Success produces a `subscribed` frame with group ID and revision; failure denies the subscription. Polling rechecks authorization, including idle session revocation, so a successful initial subscription does not grant access forever.

Replay uses the same ordered history for catch-up and ongoing delivery. The client tracks each group's applied cursor. If retained history cannot satisfy recovery, `resync_required` leads the client to reload an authorized snapshot. Its reconnect logic uses a fresh ticket for a new socket because the old ticket has already been consumed.

### Outbox and consumer ordering

The central publication sequence in `OutboxPublisher.tick` is:

```ts
await this.stream.publish(JSON.stringify(event));
await afterPublish?.(claim);
await this.repository.published(claim);
```

`JSON.stringify` turns the event object into wire text. `afterPublish?.(claim)` optionally invokes a test fault hook; it is not a user-facing business operation. Marking published comes last because marking before sending could lose an event. Failure after sending can cause duplicate delivery, so the event retains its original business event ID across retries.

The revocation consumer validates the event and calls `repository.apply(event)` before acknowledging its stream entry. Its durable receipt and projection prevent applying the same event twice after a crash. A stream entry ID identifies transport position; a stable event ID identifies the business event. They solve different problems.

Explain the crash cases aloud: before publish, retry the outbox; after publish but before marking, duplicate publication is possible; after consumer commit but before ACK, redelivery is possible and the receipt prevents a second application. Repeatedly invalid events have a bounded failure budget and dead-letter handling. None of this is a promise of exactly-once network delivery.
