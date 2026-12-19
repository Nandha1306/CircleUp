# Identity service

Identity owns registration-age checks, email verification and sessions. Current modules implement calendar age policy, local OTP/mailbox demonstrations and PostgreSQL registration storage. HTTP integration, real email delivery, policy administration and real sessions are separate increments.

## Current files and flow

- [otp.ts](src/otp.ts): issues and verifies local email codes using Node's built-in crypto, with an injected clock/generator for tests. [OTP tests](../../tests/identity-otp.test.ts) exercise lifecycle boundaries.
- [otp-delivery.ts](src/otp-delivery.ts): internal delivery interface and recipient-scoped fake mailbox with a local/test guard.
- [request-email-otp.ts](src/request-email-otp.ts): coordinates issue/send and returns code-free decisions. [Delivery tests](../../tests/identity-otp-delivery.test.ts) cover the connected local flow.

- [registration-age-policy.ts](src/registration-age-policy.ts): development defaults, policy validation and DOB eligibility decisions.
- [routes.ts](src/routes.ts): route-registration placeholder; the age module is not wired to an endpoint yet.
- [server.ts](src/server.ts): starts the existing shared service on port 8101.
- [Tests](../../tests/identity-registration-age.test.ts): policy validation, invalid dates, birthdays and leap years.

The caller supplies DOB, today's calendar date and the applicable policy. The module validates the policy/date, counts completed birthdays and returns eligibility. No I/O, clock reading or database is involved. Dates must use YYYY-MM-DD. The eventual caller must derive today's date from an explicitly agreed policy timezone; this module does not select one.

## Defaults and decisions

Timezone rollout is documented in the [age-policy lesson](../../learning/services/identity/01-registration-age-policy.md#timezone-rollout-current-and-planned). The current module only accepts a calendar date. UTC is the planned initial registration cutoff; server-resolved regional IANA zones are a later extension after the governing region/timezone rule is agreed. Neither clock-to-date integration is implemented yet. Update that same lesson when either stage ships.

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

This store is for local development/tests: restarting loses challenges, replicas do not share state, records have no automatic cleanup and a resend resets the per-code attempt budget. Before public exposure, add durable atomic consumption, account/IP abuse controls, bounded retention, delivery failure handling and production fixture guards. No registration endpoint uses this class yet. See [the OTP lesson](../../learning/services/identity/02-otp-lifecycle.md) for the implementation walkthrough and staged rollout.

Verified locally on Node 22.14.0: 20 OTP tests and 30 age-policy tests pass, root TypeScript checking passes, and focused OTP lint passes. Node 24 CI and external integrations remain pending.

## Fake mailbox and coordinator

Construct InMemoryEmailOtp, FakeOtpMailbox and RequestEmailOtp once per local flow. Await request.request(email), then inspect mailbox.read(email) only in trusted tests/local code. The result reports sent, RESEND_COOLDOWN or DELIVERY_FAILED and contains no code. sent means the adapter completed; for the fake mailbox it means captured in memory, not delivered over email. Read returns copies and clear removes captured messages.

FakeOtpMailbox requires NODE_ENV=test or CIRCLEUP_LOCAL=1 with NODE_ENV other than production. The guard runs at construction and use. No inbox HTTP endpoint or automatic server registration exists. The mailbox retains plaintext codes and recipients until clear/restart and is not a persistent delivery queue. Treat inspection as sensitive; recipient filtering is a convenience, not user authentication.

The coordinator does not send during cooldown. It awaits the delivery adapter, hides provider errors, and retains challenge/cooldown on failure because delivery may have succeeded before acknowledgement failed. It does not automatically retry or roll back. Invalid lifecycle configuration/input still throws for a later boundary to handle. Adapter timeout, durable retries and replacement/late-delivery ordering need agreement before real provider integration.

Read [the delivery lesson](../../learning/services/identity/03-fake-mailbox-delivery.md) for code excerpts, the async flow, tests and extension instructions. No new dependency, HTTP handler, account creation or database migration is included.

Delivery verification: all nine new cases pass alongside the existing 50 Identity cases. Root TypeScript checking and focused delivery lint also pass on local Node 22.14.0; Node 24 hosted verification remains pending.

## Durable registration storage

[store.ts](src/registration/store.ts) stores challenges and accounts in Identity's own database. It serializes each canonical email using a transaction-scoped PostgreSQL advisory lock. Failed attempts commit even though the caller receives a denial. Valid verification, new-account insertion and consumption commit together. A synchronous, side-effect-free session response factory is the NA-A02 integration boundary; its failure rolls back the registration transaction.

[database.ts](src/registration/database.ts) requires IDENTITY_DATABASE_URL. Pools use bounded connection/query waits. [migrate.ts](src/registration/migrate.ts) applies [migration 001](migrations/001_identity_registration.sql) once in a transaction and refuses other database names than circleup_identity. It creates a development global policy of 18–90 inclusive with UTC evaluation. Production policy approval, scoped overrides, policy editor/audit/outbox and cleanup are not implemented here.

OTP hashes use a caller-supplied secret of at least 32 bytes, copied into the store. Replicas/restarts must use the same secret to verify existing challenges. Neither connection strings nor secrets belong in Git. The OTP development settings remain five minutes, five failed attempts and 60-second resend cooldown. New issuance commits before fake delivery; failures keep that challenge/cooldown. Only verified contact information reaches the session boundary; DOB stays in Identity.

The email domain is lowercased and surrounding whitespace removed; local-part case is preserved. This explicit canonicalization differs from the earlier isolated memory example, which only trims. Consumer agreement remains pending. UTC is now implemented when PostgreSQL registration calculates today's calendar date; regional IANA support remains planned.

Database tests are opt-in: set IDENTITY_DB_TEST=1 and IDENTITY_DATABASE_URL for a dedicated circleup_identity test database, then run `pnpm exec vitest run tests/identity-registration-db.test.ts`. Tests use unique emails, delete only their records and close the pool. They apply migrations and must never target a production database. Twelve PostgreSQL 16 acceptance cases passed locally, including concurrency, attempts, exact expiry, UTC age boundaries and rollback. See [lesson 04](../../learning/services/identity/04-durable-registration.md).
