# Identity service

GET/PATCH `/v1/auth/profile` reads the current account and changes only its display name. It reuses protected web-cookie/mobile-Bearer transport and active-session checks. DOB, email, region, consent and roles cannot be changed through this endpoint; DOB is omitted from responses. No migration is needed. The connected web Profile screen uses this API. See the [profile and closeout lesson](../../learning/tasks/07-identity-closeout.md) for code, examples, checks and remaining CU-040/CU-041 scope.

Browser writes require the configured exact Origin. A same-origin browser GET without Origin must carry `Sec-Fetch-Site: same-origin` and `X-CircleUp-Client: web`; other requests use the existing explicit transport checks.

A06 adds POST /v1/auth/admin/session: an active member session plus provisioned TOTP
MFA issues a five-minute policy credential. Apply migration 004 first and configure
IDENTITY_ADMIN_GRANTS_FILE privately. Private SessionStatusService shares the existing
mTLS port 9101; authorize owner certificate fingerprints with
IDENTITY_SESSION_CLIENT_FINGERPRINTS. Provisioning, request examples and limits:
[A06 learning guide](../../learning/services/realtime/11-live-revocation-and-tls.md).

Admins with `users.read` can read `GET /v1/admin/totals/accounts`: active and suspended accounts as numbers. A regional number below 5 is sent as `fewerThan: 5`.

Teens and parents: an account under 18 without an approved parent gets a waiting token that every other service refuses. `GET /v1/auth/guardianship`, `POST /v1/auth/guardian-links`, `POST …/{linkId}/decision` and `DELETE …/{linkId}` manage the link; `GuardianshipService.CheckGuardian` answers other services on port 9101. Apply migration 006 before starting this version. The default minimum registration age stays 18, so teens can register only after an administrator lowers it. See the [teen and parent lesson](../../learning/services/identity/14-teens-and-parents.md).

Turning 18: `pnpm identity:turning-18` (image: `node turning-18-worker.mjs`) finds members with a parent link who are now 18 and writes one `member.became_adult` event each. It needs only `IDENTITY_DATABASE_URL` and migration 010. The existing publisher sends the event. Update Realtime before starting it. See the [turning 18 lesson](../../learning/services/identity/19-turning-18.md).

Identity owns registration-age checks, email verification and sessions. NA-A01 connects OTP/account registration; NA-A02 adds signed access tokens, durable refresh rotation, logout and private join eligibility. Fake email delivery remains local-only. Non-local OTP delivery uses Brevo. Live delivery and staging login await DevOps configuration. A06 adds MFA-backed owner policy grants and private live-session checks; see the learning guide below.

## Current files and flow

Each source function/method has a short purpose comment. Follow the [ordered learning course](../../learning/services/identity/README.md): start with the whole-flow/change map, then startup, OTP, delivery, ages, registration, sessions and eligibility. Lessons 00–10 place actual code beside syntax and business-logic explanations. Comments explain decisions and limitations without changing runtime behavior.

- [otp-rules.ts](src/otp-rules.ts): shared generation, protected comparison, expiry, attempt limits and cooldown rules.
- [otp.ts](src/otp.ts): small memory adapter using those shared rules. [OTP tests](../../tests/identity-otp.test.ts) exercise lifecycle boundaries.
- [registration/service.ts](src/registration/service.ts): registration decisions and transaction orchestration without SQL.
- [registration/repository.ts](src/registration/repository.ts): SQL, row mapping, locks and commit/rollback.
- [registration/types.ts](src/registration/types.ts) and [errors.ts](src/registration/errors.ts): shared interfaces and safe business errors; routes do not import a concrete database implementation.
- [otp-delivery.ts](src/otp-delivery.ts): internal delivery interface and recipient-scoped fake mailbox with a local/test guard.
- [request-email-otp.ts](src/request-email-otp.ts): coordinates issue/send and returns code-free decisions. [Delivery tests](../../tests/identity-otp-delivery.test.ts) cover the connected local flow.

- [registration-age-policy.ts](src/registration-age-policy.ts): development defaults, policy validation and DOB eligibility decisions.
- [routes.ts](src/routes.ts): request/verify input validation, Problem errors and dependency-aware readiness.
- [server.ts](src/server.ts): private service on 8101; explicit local demo wiring with guarded fake providers.
- [Tests](../../tests/identity-registration-age.test.ts): policy validation, invalid dates, birthdays and leap years.

The pure age module takes DOB, today's calendar date and policy. The PostgreSQL store now supplies the trusted server's UTC date and the stored global policy. DOB remains a YYYY-MM-DD date inside Identity.

## Defaults and decisions

Timezone rollout is documented in the [age-policy lesson](../../learning/services/identity/05-registration-age-policy.md#timezone-rollout-current-and-planned). UTC registration cutoff is implemented in the PostgreSQL flow. Server-resolved regional IANA zones remain a later extension after the governing region/timezone rule is agreed.

The frozen development defaults (18–90 inclusive) mirror OpenAPI examples and are not approved production enrollment values. Configure the eventual policy provider after the cohort is agreed. February 29 birthdays advance on March 1 in non-leap years; confirm this convention before enrollment. This function returns no DOB or age, though callers still must avoid logging their inputs.

## Run and verify

Use the project's Node 24 and pnpm 10.28.2 environment with dependencies installed. From the repository root:

```sh
pnpm exec vitest run tests/identity-registration-age.test.ts
pnpm exec vitest run tests/identity-otp.test.ts
pnpm exec vitest run tests/identity-otp-delivery.test.ts
pnpm exec tsc --noEmit
```

The focused tests should pass. Invalid policy settings or an invalid server date throw errors. Invalid/future user DOB produces INVALID_DATE_OF_BIRTH; a valid DOB outside the inclusive range produces AGE_OUTSIDE_POLICY. These are internal decisions, not HTTP status codes yet.

For a full walkthrough, modification exercise and verification record, see [the registration-age lesson](../../learning/services/identity/05-registration-age-policy.md). Change policy inputs rather than rewriting birthday logic to support a different range. Keep tests and documentation aligned with any approved calendar-rule change.

## OTP development increment

Create one InMemoryEmailOtp instance and reuse it across calls. issue(email) returns internal delivery digits and expiry, or a cooldown decision. verify(email, code) returns success once or an internal denial reason. The defaults are six digits, five-minute validity, five failed attempts and a 60-second resend cooldown. Replacement invalidates the previous code and resets attempts; repeated identical digits are regenerated with bounded retries. No extra dependency was added.

Lifecycle records contain keyed hashes, not plaintext codes; the secret is random per instance. The issued code is sensitive internal delivery output and must never reach an HTTP response or log. The fake mailbox intentionally retains plaintext messages for local inspection. Input is trimmed but full email validation and shared account case-normalization rules belong to the HTTP/account integration. Timestamps are epoch milliseconds, so expiry is independent of calendar timezone.

InMemoryEmailOtp remains a development/test adapter: restart loses its state. HTTP demo registration uses RegistrationService with PostgresRegistrationRepository. Both adapters use OtpRules; there is no separate PostgreSQL copy of the OTP algorithm. Neither backend has automatic retention cleanup or complete account/IP abuse controls; resend resets the per-code attempt budget. See [the OTP lesson](../../learning/services/identity/03-otp-lifecycle.md).

Verified locally on Node 22.14.0: 20 OTP tests and 30 age-policy tests pass, root TypeScript checking passes, and focused OTP lint passes. Node 24 CI and external integrations remain pending.

## Fake mailbox and coordinator

Construct InMemoryEmailOtp, FakeOtpMailbox and RequestEmailOtp once per local flow. Await request.request(email), then inspect mailbox.read(email) only in trusted tests/local code. The result reports sent, RESEND_COOLDOWN or DELIVERY_FAILED and contains no code. sent means the adapter completed; for the fake mailbox it means captured in memory, not delivered over email. Read returns copies and clear removes captured messages.

FakeOtpMailbox requires NODE_ENV=test or CIRCLEUP_LOCAL=1 with NODE_ENV other than production. The guard runs at construction and use. No inbox HTTP endpoint or automatic server registration exists. The mailbox retains plaintext codes and recipients until clear/restart and is not a persistent delivery queue. Treat inspection as sensitive; recipient filtering is a convenience, not user authentication.

The coordinator does not send during cooldown. It awaits the delivery adapter, hides provider errors, and retains challenge/cooldown on failure because delivery may have succeeded before acknowledgement failed. It does not automatically retry or roll back. Invalid lifecycle configuration/input still throws for a later boundary to handle. Brevo checks the current challenge and caps the timeout at five seconds or the remaining lifetime, whichever is shorter.

Read [the delivery lesson](../../learning/services/identity/04-fake-mailbox-delivery.md) for code excerpts, the async flow, tests and extension instructions. The connected HTTP/database increment is described below.

Delivery verification: all nine new cases pass alongside the existing 50 Identity cases. Root TypeScript checking and focused delivery lint also pass on local Node 22.14.0; Node 24 hosted verification remains pending.

## Durable registration storage

[repository.ts](src/registration/repository.ts) stores challenges and accounts in Identity's own database. It serializes each canonical email using a transaction-scoped PostgreSQL advisory lock. [service.ts](src/registration/service.ts) applies shared OTP/age rules and coordinates the operations inside that transaction. Failed attempts commit even though the caller receives a denial. NA-A02 now awaits session creation on that same connection, so account, session/refresh insertion and OTP consumption commit together. Session/signing failure rolls the transaction back. Migration 002 adds session storage; it does not rewrite account records.

[database.ts](src/registration/database.ts) requires IDENTITY_DATABASE_URL. Pools use bounded connection/query waits. [migrate.ts](src/registration/migrate.ts) applies [001](migrations/001_identity_registration.sql) and [002](migrations/002_identity_sessions.sql) once in a transaction and refuses other database names than circleup_identity. Version 001 creates the development 18–90 inclusive UTC policy; version 002 adds sessions. Production policy approval, scoped overrides, policy editor/audit/outbox and cleanup remain separate work.

OTP hashes use a caller-supplied secret of at least 32 bytes, copied into the store. Replicas/restarts must use the same secret to verify existing challenges. Neither connection strings nor secrets belong in Git. The OTP development settings remain five minutes, five failed attempts and 60-second resend cooldown. New issuance commits before fake delivery; failures keep that challenge/cooldown. Only verified contact information reaches the session boundary; DOB stays in Identity.

The email domain is lowercased and surrounding whitespace removed; local-part case is preserved. This explicit canonicalization differs from the earlier isolated memory example, which only trims. Consumer agreement remains pending. UTC is now implemented when PostgreSQL registration calculates today's calendar date; registration-specific regional IANA support remains planned; NA-A02 join eligibility separately supports the requested IANA zone.

Database tests are opt-in: set IDENTITY_DB_TEST=1 and IDENTITY_DATABASE_URL for a dedicated circleup_identity test database, then run `pnpm exec vitest run tests/identity-registration-db.test.ts`. Tests use unique emails, delete only their records and close the pool. They apply migrations and must never target a production database. Thirteen PostgreSQL 16 acceptance cases cover concurrency, attempts, exact expiry, UTC age boundaries, rollback and the connected HTTP flow. See [lesson 04](../../learning/services/identity/06-durable-registration.md).

## Run the connected NA-A01 demo

1. Use Node 24 and pnpm 10.28.2. Install locked dependencies from the root.
2. Have DevOps supply a dedicated circleup_identity PostgreSQL database and restricted user. For disposable local testing, PostgreSQL 16 is supported. Do not point the demo at production.
3. Copy [config.example.env](config.example.env) to ignored `.env.identity.local` at the repository root. Set IDENTITY_DATABASE_URL locally. Generate a 32-byte random hex secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and put it in IDENTITY_OTP_SECRET. Do not commit or share the value. Reuse it across local restarts if outstanding codes should stay verifiable.
4. Run `pnpm identity:migrate`, then `pnpm identity:demo`. The CLI refuses production demo mode, binds to 127.0.0.1:8101 and uses a fake mailbox. Startup fails if the migration/database is unavailable.
5. POST `/v1/auth/otp/request` with `{ "email": "ana@example.org" }` returns 202 `{ "accepted": true }`. Within cooldown it returns 429 with Retry-After. POST `/v1/auth/otp/verify` requires email/code and a profile for new accounts. Full examples are in OpenAPI and lesson 05.

The fake inbox is accessible only through the injected mailbox object's read() method in trusted tests/debugging. There is intentionally no public inbox or code logging. For the complete request/verify walkthrough use the PostgreSQL acceptance test, which creates its own app/mailbox and retrieves code internally. A standalone curl user cannot retrieve a code from the demo server; the standalone demo intentionally uses fake delivery.

For manual Postman verification, stop any existing process on 8101, select `Identity: fake mailbox debug` in VS Code's Run and Debug panel and press F5. The [launch configuration](../../.vscode/launch.json) loads the root env file and runs the existing demo through tsx in development mode. Set a breakpoint on `this.messages.push({ ...message })` in otp-delivery.ts before requesting a code. While paused, inspect message.code locally, then resume before submitting verification. Expiry keeps advancing while paused, so resume promptly. Do not log codes or share screenshots of secrets.

## HTTP behavior and integration limits

Request and verification routes validate schemas and emit application/problem+json errors. Unknown fields are rejected before Fastify strips them. Expired/used/incorrect/locked codes receive the same 401 INVALID_OTP response. New-account profile errors return 400 or 403 and roll back account creation/consumption. Existing users need only email/code; their stored profiles are not overwritten. Missing dependencies in route tests return 503. Standalone startup with missing configuration exits before listening.

The configured local demo now issues ES256 access JWTs and persists a login plus its initial refresh generation in the registration transaction. Legacy combined admin OTP requests still fail closed; configured administrators elevate an active session through POST /v1/auth/admin/session with TOTP MFA. No production email provider or end-user production deployment is enabled. Other services must explicitly trust the issuer/audience/public key and integrate revocation before using these tokens.

Read [VERIFIED_CONTACT.md](VERIFIED_CONTACT.md) before integration with Pavi; it records implemented contact fields and the pending token mapping/agreement. Read [lesson 05](../../learning/services/identity/02-startup-and-http-flow.md) for Fastify syntax, exact request flow and step-by-step modifications.

Historical NA-A01 verification before NA-A02: 90 focused cases passed on local Node 22.14.0 (including six shared service probes). All 84 Identity-specific cases also passed on Node 24 in Docker. Thirteen PostgreSQL acceptance cases passed again on a fresh PostgreSQL 16 database under Node 24, proving first-time and repeat migration. Full local pnpm check and the Node 24 production image build passed. These results supersede earlier increment counts above. Hosted CI and actual deployment are unverified. NA-A01 local implementation criteria are demonstrated; Pavi's review/contact agreement and confirmed production defaults remain open acceptance items.

## NA-A02 setup and operations

New code: [sessions](src/sessions/service.ts), [token provider](src/sessions/tokens.ts), [session SQL](src/sessions/repository.ts), [HTTP transport](src/sessions/transport.ts), [bootstrap](src/bootstrap.ts), [eligibility decisions](src/eligibility/service.ts), [eligibility SQL](src/eligibility/repository.ts) and [gRPC listener](src/eligibility/server.ts). Expanded [HTTP schemas](src/http-schemas.ts) keep nested validation readable. All HTTP paths use the /v1 prefix.

1. Run `pnpm run identity:setup` once from the repository root. It generates local-only signing keys and CA/server/Groups certificates under ignored .tmp/identity-local. Requires OpenSSL (Git for Windows supplies the default Windows path). It refuses an existing directory, avoiding accidental key rotation; reuse existing material. Certificates expire after 30 days. Renew deliberately and update the pinned Groups fingerprint when replacing its certificate. Production provisioning is DevOps work.
2. Add the new settings from [config.example.env](config.example.env) to your existing ignored .env.identity.local, preserving its database URL and OTP secret. The setup command prints the public Groups certificate fingerprint. Never paste the signing private key into an environment value, log or commit. Set IDENTITY_WEB_ORIGIN to the exact HTTPS browser origin, with no trailing slash. Cookie integration requires HTTPS; direct HTTP Postman requests can use mobile transport.
3. Run `pnpm run identity:migrate`. The runner now applies [002](migrations/002_identity_sessions.sql) once after 001. It creates sessions and refresh_credentials without rewriting accounts or the UTC registration policy. Existing accounts/challenges remain compatible. No existing unsigned fixture can become an authenticated token. Do not drop tables to roll back; older code can ignore the added tables, while session-enabled code requires migration 002.
4. Run `pnpm run identity:demo`. It requires valid signing configuration, migration 002, exact web origin and RPC TLS settings. It listens on loopback 8101 for local HTTP and 9101 for private mTLS eligibility. A setup failure closes the pool; stopping HTTP also stops RPC and closes storage. Unconfigured non-local startup exits before listening.
5. Configure only the Groups process with GROUPS_IDENTITY_TARGET=localhost:9101, GROUPS_IDENTITY_TLS_DIR pointing to .tmp/identity-local/groups and the agreed GROUPS_POLICY_TIME_ZONE. Synthetic fixture user IDs must match Identity accounts when integrating the Groups demo. Identity authorizes the pinned Groups leaf certificate after mTLS CA validation. Another certificate signed by that CA is denied.

Send `X-CircleUp-Client: mobile` for Postman/mobile verification, refresh and logout, with no Origin or browser cookies. Verify returns accessToken, refreshToken, expiresIn and tokenType. POST /v1/auth/session/refresh takes `{ "refreshToken": "the actual issued value" }`; DELETE /v1/auth/session takes Authorization: Bearer with the current access token. A replayed refresh revokes that login family. Repeated logout using a revoked access credential returns 401. Clients must serialize refresh requests; concurrent duplicates trigger strict replay revocation.

Browser requests use `X-CircleUp-Client: web`, the configured exact Origin and credentials-enabled fetch. The server sets Secure HttpOnly SameSite=Strict cookies: circleup_access at /v1, circleup_refresh at /v1/auth/session. Browser JSON excludes refreshToken but still contains accessToken for the existing response contract; keep access credentials in memory, not localStorage/sessionStorage. Exact Origin plus the required custom header and restricted CORS protect cookie operations. Browser refresh can omit the body; mixing a body token with web cookies is rejected. Cookies clear with identical paths after logout or refresh authentication denial. Refresh cookie duration follows remaining absolute family lifetime. Server revocation/expiry remains authoritative.

Access JWTs use ES256, typ at+jwt, a configured key ID/issuer/audience, 15-minute expiry and zero clock tolerance. Claims contain sub, sid, email, email_verified, iat, exp and jti; no DOB, age, phone or admin role. Identity's authentication operation checks signature/claims AND current stored family state. A06 connects Groups/Location HTTP requests to Identity live-session checks and Realtime sockets to the revocation projection. Signature verification alone is insufficient.

CheckJoinEligibility accepts Groups' user ID, positive version string such as v2, age bounds and IANA timezone. Identity derives the trusted current date in that zone and reads DOB privately. Missing accounts are denied. Invalid input returns INVALID_ARGUMENT; database errors return UNAVAILABLE; unauthorized certificates return PERMISSION_DENIED. The result contains only eligible and the requested policyVersion. Registration still evaluates its global UTC policy; join-policy versions belong to Groups. Pool acquisition is bounded at five seconds and eligibility SQL at 800 ms; the Groups caller has a 1.2-second RPC deadline, so a saturated pool can cause a caller timeout before storage acquisition completes.

Run the opt-in suites only against a disposable circleup_identity database:

```powershell
$env:IDENTITY_DB_TEST = '1'
# Supply the disposable test URL through IDENTITY_DATABASE_URL.
pnpm exec vitest run tests/identity-registration-db.test.ts tests/identity-sessions-db.test.ts
```

The session suite uses OpenSSL to create disposable TLS material and runs real HTTPS and the actual Groups RPC client against Identity. CI now requires both registration and sessions suites in identity-db. Learning: [session walkthrough](../../learning/services/identity/07-sessions-and-tokens.md) and [eligibility walkthrough](../../learning/services/identity/08-join-eligibility.md). The learning folder remains intentionally ignored/local.

## NA-A03 transactional revocation delivery

Session revocation now atomically writes an account.revoked event to identity.event_outbox on the same PostgreSQL connection. Apply additive [migration 003](migrations/003_identity_event_outbox.sql) before session-enabled startup. It does not rewrite accounts or token formats. The conditional active-to-revoked transition queues one event per login family, using the HTTP request ID when supplied and a generated correlation ID for older direct/test callers. A failed outbox insert rolls back the revocation. Replay revocation/event still commits before its public 401 response.

Run the standalone publisher with `pnpm run identity:publish` after configuring ignored .env.events.local. It claims bounded due rows, publishes the stored UUID/envelope and marks publication only after confirmation. Unknown outcomes retry with the original UUID and backoff. It never contacts Valkey inside the logout transaction. Read [Realtime operations](../realtime/README.md) for the separate consumer database, worker commands, recovery/retention limitations and opt-in tests.

No additional public endpoint is introduced. Immediate Identity authentication still checks the stored session; Realtime asynchronously records revocations for NA-A04. Other protected APIs and actual socket disconnection are not automatically integrated. Worker lag is therefore separate from HTTP health/readiness. Production broker persistence/TLS/ACLs and retention/redrive policy remain operational prerequisites.

Code/logic lessons: [outbox producer](../../learning/services/identity/12-outbox-code-and-logic.md), [shared event transport](../../learning/shared/01-durable-events.md), [Realtime receipts](../../learning/services/realtime/01-revocation-consumer.md). Learning remains local/ignored.

## CI database acceptance

Final NA-A02 local verification on Node 24.24.0: 116 Identity tests passed, including 23 PostgreSQL cases. Full pnpm check passed with 108 ordinary tests and 24 opt-in skips, plus lint, type checks, contracts and builds. The final Node 24 image built successfully. Actual HTTPS cookie flow, Groups-client mTLS allow/deny, replay/concurrency and configured bootstrap were verified. An overloaded concurrent build/check attempt timed out during test startup; the final standalone run passed without a timeout change. Hosted CI, deployment and team acceptance are pending; these local results do not claim them.

The CI identity-db job uses disposable PostgreSQL 16 and the same selected PR merge revision as code/image checks. It runs both opt-in registration and session suites and is required by the final gate. The event-delivery job separately requires PostgreSQL/Valkey crash/restart acceptance. Credentials in those jobs are public test-only values. The normal test command skips database tests unless explicitly enabled. See [the acceptance lesson](../../learning/services/identity/09-verification-and-handoff.md).

NA-A03 local verification on Node 24: 44 focused tests passed, including all 23 existing Identity PostgreSQL cases and 11 event cases. Full `pnpm check` passed (111 ordinary tests; 34 opt-in cases skipped there and selected integration suites run separately). Both Node 24 images built; bundled migrations and worker startup/SIGTERM shutdown passed using disposable databases. Hosted CI and deployment remain unverified.

## Brevo runtime handoff

DevOps owns the following deployment steps. No AWS resources were provisioned
and no credentials are needed for the offline tests.

- Store the Brevo transactional key in AWS Secrets Manager. Inject its **value**
  into Identity as `BREVO_API_KEY` at process startup. The app reads the
  environment, does not fetch AWS secrets and cannot resolve an ARN as a key.
  Never put the key in Git, an image, a task's plain environment section,
  logs or a PR. Give the deployment injector access only to the required
  secret and any required customer-managed decryption key.
- If using ECS, use a container `secrets` entry with name `BREVO_API_KEY`
  and the correct secret or JSON field reference in `valueFrom`. The task
  execution role needs retrieval permission. Replace running tasks after
  rotation. See [AWS injection guidance](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html).
- Supply a verified `BREVO_SENDER_EMAIL` and optional `BREVO_SENDER_NAME`.
  Allow HTTPS egress to api.brevo.com. Keep `CIRCLEUP_LOCAL` and
  `IDENTITY_DEMO_MODE` unset outside the demo. Only the explicit non-production
  demo selects the fake mailbox.
- DevOps must choose the actual private address for `IDENTITY_GRPC_BIND_ADDRESS`.
  Use an assigned RFC 1918 IPv4 or unique-local IPv6 address without a port.
  Missing, public and wildcard addresses fail closed. Keep 9101 private,
  reachable only by authorized workloads, with no public ingress or APISIX
  route. Keep the existing `IDENTITY_GRPC_TLS_DIR` CA, key and cert PEM files,
  Groups certificate fingerprint and session/guardian workload allowlists.
  Confirm the assigned interface, DNS, certificate names and network policy
  before rollout. HTTP 8101 retains its existing non-local mTLS setup.
- Preserve the existing database, signing keys, OTP secret, exact HTTPS
  origins and admin grants configuration. No OTP RPC or Groups change.
  Verify readiness and authorized/denied workload access before attempting
  a controlled staging login. A health probe cannot prove Brevo acceptance.
- Only after explicit approval, test provider acceptance and mailbox receipt,
  then staging member login and admin login with MFA. Record each separately
  without email addresses, codes, tokens or raw payloads. Roll back to the
  previous approved image on failure. Never enable a fake mailbox in staging.

[Delivery walkthrough](../../learning/notifications/08-brevo-email.md)
