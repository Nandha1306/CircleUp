# Identity service

Identity owns registration-age checks, email verification and sessions. NA-A01 now connects OTP HTTP routes, fake delivery, PostgreSQL account/challenge storage and global registration-age policy. Real sessions/cookies remain NA-A02; real Notifications delivery, scoped policy administration and production enrollment approval are not complete.

## Current files and flow

Each source function/method has a short purpose comment. Follow the route comments into the coordinator/store, then use learning lessons 00–06 for the longer code walkthrough. Comments explain decisions and limitations without changing runtime behavior.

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

Timezone rollout is documented in the [age-policy lesson](../../learning/services/identity/01-registration-age-policy.md#timezone-rollout-current-and-planned). UTC registration cutoff is implemented in the PostgreSQL flow. Server-resolved regional IANA zones remain a later extension after the governing region/timezone rule is agreed.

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

For a full walkthrough, modification exercise and verification record, see [the registration-age lesson](../../learning/services/identity/01-registration-age-policy.md). Change policy inputs rather than rewriting birthday logic to support a different range. Keep tests and documentation aligned with any approved calendar-rule change.

## OTP development increment

Create one InMemoryEmailOtp instance and reuse it across calls. issue(email) returns internal delivery digits and expiry, or a cooldown decision. verify(email, code) returns success once or an internal denial reason. The defaults are six digits, five-minute validity, five failed attempts and a 60-second resend cooldown. Replacement invalidates the previous code and resets attempts; repeated identical digits are regenerated with bounded retries. No extra dependency was added.

Lifecycle records contain keyed hashes, not plaintext codes; the secret is random per instance. The issued code is sensitive internal delivery output and must never reach an HTTP response or log. The fake mailbox intentionally retains plaintext messages for local inspection. Input is trimmed but full email validation and shared account case-normalization rules belong to the HTTP/account integration. Timestamps are epoch milliseconds, so expiry is independent of calendar timezone.

InMemoryEmailOtp remains a development/test adapter: restart loses its state. HTTP demo registration uses RegistrationService with PostgresRegistrationRepository. Both adapters use OtpRules; there is no separate PostgreSQL copy of the OTP algorithm. Neither backend has automatic retention cleanup or complete account/IP abuse controls; resend resets the per-code attempt budget. See [the OTP lesson](../../learning/services/identity/02-otp-lifecycle.md).

Verified locally on Node 22.14.0: 20 OTP tests and 30 age-policy tests pass, root TypeScript checking passes, and focused OTP lint passes. Node 24 CI and external integrations remain pending.

## Fake mailbox and coordinator

Construct InMemoryEmailOtp, FakeOtpMailbox and RequestEmailOtp once per local flow. Await request.request(email), then inspect mailbox.read(email) only in trusted tests/local code. The result reports sent, RESEND_COOLDOWN or DELIVERY_FAILED and contains no code. sent means the adapter completed; for the fake mailbox it means captured in memory, not delivered over email. Read returns copies and clear removes captured messages.

FakeOtpMailbox requires NODE_ENV=test or CIRCLEUP_LOCAL=1 with NODE_ENV other than production. The guard runs at construction and use. No inbox HTTP endpoint or automatic server registration exists. The mailbox retains plaintext codes and recipients until clear/restart and is not a persistent delivery queue. Treat inspection as sensitive; recipient filtering is a convenience, not user authentication.

The coordinator does not send during cooldown. It awaits the delivery adapter, hides provider errors, and retains challenge/cooldown on failure because delivery may have succeeded before acknowledgement failed. It does not automatically retry or roll back. Invalid lifecycle configuration/input still throws for a later boundary to handle. Adapter timeout, durable retries and replacement/late-delivery ordering need agreement before real provider integration.

Read [the delivery lesson](../../learning/services/identity/03-fake-mailbox-delivery.md) for code excerpts, the async flow, tests and extension instructions. The connected HTTP/database increment is described below.

Delivery verification: all nine new cases pass alongside the existing 50 Identity cases. Root TypeScript checking and focused delivery lint also pass on local Node 22.14.0; Node 24 hosted verification remains pending.

## Durable registration storage

[repository.ts](src/registration/repository.ts) stores challenges and accounts in Identity's own database. It serializes each canonical email using a transaction-scoped PostgreSQL advisory lock. [service.ts](src/registration/service.ts) applies shared OTP/age rules and coordinates the operations inside that transaction. Failed attempts commit even though the caller receives a denial. Valid verification, new-account insertion and consumption commit together. A synchronous, side-effect-free session response factory is the NA-A02 integration boundary; its failure rolls back the registration transaction. The old combined store.ts was removed; no SQL migration or data rewrite is needed for this structural change.

[database.ts](src/registration/database.ts) requires IDENTITY_DATABASE_URL. Pools use bounded connection/query waits. [migrate.ts](src/registration/migrate.ts) applies [migration 001](migrations/001_identity_registration.sql) once in a transaction and refuses other database names than circleup_identity. It creates a development global policy of 18–90 inclusive with UTC evaluation. Production policy approval, scoped overrides, policy editor/audit/outbox and cleanup are not implemented here.

OTP hashes use a caller-supplied secret of at least 32 bytes, copied into the store. Replicas/restarts must use the same secret to verify existing challenges. Neither connection strings nor secrets belong in Git. The OTP development settings remain five minutes, five failed attempts and 60-second resend cooldown. New issuance commits before fake delivery; failures keep that challenge/cooldown. Only verified contact information reaches the session boundary; DOB stays in Identity.

The email domain is lowercased and surrounding whitespace removed; local-part case is preserved. This explicit canonicalization differs from the earlier isolated memory example, which only trims. Consumer agreement remains pending. UTC is now implemented when PostgreSQL registration calculates today's calendar date; regional IANA support remains planned.

Database tests are opt-in: set IDENTITY_DB_TEST=1 and IDENTITY_DATABASE_URL for a dedicated circleup_identity test database, then run `pnpm exec vitest run tests/identity-registration-db.test.ts`. Tests use unique emails, delete only their records and close the pool. They apply migrations and must never target a production database. Thirteen PostgreSQL 16 acceptance cases cover concurrency, attempts, exact expiry, UTC age boundaries, rollback and the connected HTTP flow. See [lesson 04](../../learning/services/identity/04-durable-registration.md).

## Run the connected NA-A01 demo

1. Use Node 24 and pnpm 10.28.2. Install locked dependencies from the root.
2. Have DevOps supply a dedicated circleup_identity PostgreSQL database and restricted user. For disposable local testing, PostgreSQL 16 is supported. Do not point the demo at production.
3. Copy [config.example.env](config.example.env) to ignored `.env.identity.local` at the repository root. Set IDENTITY_DATABASE_URL locally. Generate a 32-byte random hex secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and put it in IDENTITY_OTP_SECRET. Do not commit or share the value. Reuse it across local restarts if outstanding codes should stay verifiable.
4. Run `pnpm identity:migrate`, then `pnpm identity:demo`. The CLI refuses production demo mode, binds to 127.0.0.1:8101 and uses a fake mailbox. Startup fails if the migration/database is unavailable.
5. POST `/v1/auth/otp/request` with `{ "email": "ana@example.org" }` returns 202 `{ "accepted": true }`. Within cooldown it returns 429 with Retry-After. POST `/v1/auth/otp/verify` requires email/code and a profile for new accounts. Full examples are in OpenAPI and lesson 05.

The fake inbox is accessible only through the injected mailbox object's read() method in trusted tests/debugging. There is intentionally no public inbox or code logging. For the complete request/verify walkthrough use the PostgreSQL acceptance test, which creates its own app/mailbox and retrieves code internally. A standalone curl user cannot retrieve a code from the demo server; real mailbox delivery is a later integration.

For manual Postman verification, stop any existing process on 8101, select `Identity: fake mailbox debug` in VS Code's Run and Debug panel and press F5. The [launch configuration](../../.vscode/launch.json) loads the root env file and runs the existing demo through tsx in development mode. Set a breakpoint on `this.messages.push({ ...message })` in otp-delivery.ts before requesting a code. While paused, inspect message.code locally, then resume before submitting verification. Expiry keeps advancing while paused, so resume promptly. Do not log codes or share screenshots of secrets.

## HTTP behavior and integration limits

Request and verification routes validate schemas and emit application/problem+json errors. Unknown fields are rejected before Fastify strips them. Expired/used/incorrect/locked codes receive the same 401 INVALID_OTP response. New-account profile errors return 400 or 403 and roll back account creation/consumption. Existing users need only email/code; their stored profiles are not overwritten. Normal startup without configured providers returns 503 readiness and OTP dependency errors; liveness remains available.

The explicit demo returns `{ "accessToken": "local-identity-fixture-not-a-jwt", "expiresIn": 0, "tokenType": "Bearer" }` after successful verification. This only matches the Session response shape for contract demonstration. It cannot authenticate to Groups or any API. No JWT signing, cookie, refresh token, admin challenge or logout is implemented. Admin verification requests fail closed with 503. NA-A02 must replace the fixture and atomically integrate durable sessions. Production provider wiring is not enabled.

Read [VERIFIED_CONTACT.md](VERIFIED_CONTACT.md) before integration with Pavi; it records implemented contact fields and the pending token mapping/agreement. Read [lesson 05](../../learning/services/identity/05-http-registration.md) for Fastify syntax, exact request flow and step-by-step modifications.

Current connected verification: 90 focused cases passed on local Node 22.14.0 (including six shared service probes). All 84 Identity-specific cases also passed on Node 24 in Docker. Thirteen PostgreSQL acceptance cases passed again on a fresh PostgreSQL 16 database under Node 24, proving first-time and repeat migration. Full local pnpm check and the Node 24 production image build passed. These results supersede earlier increment counts above. Hosted CI and actual deployment are unverified. NA-A01 local implementation criteria are demonstrated; Pavi's review/contact agreement and confirmed production defaults remain open acceptance items.

## CI database acceptance

The CI workflow now has an identity-db job using disposable PostgreSQL 16 and the same selected PR merge revision as code/image checks. It runs the opt-in registration suite and is required by the final gate. Credentials in that job are public test-only values, not deployment credentials. The normal test command still skips database tests unless explicitly enabled. See [the acceptance lesson](../../learning/services/identity/06-verification-and-handoff.md).
