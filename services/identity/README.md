# Identity service

Identity owns registration-age checks, email verification and sessions. Current isolated modules implement calendar-based age policy and an in-memory OTP lifecycle. HTTP registration, mailbox delivery, persistence, policy administration and sessions remain unimplemented.

## Current files and flow

- [otp.ts](src/otp.ts): issues and verifies local email codes using Node's built-in crypto, with an injected clock/generator for tests. [OTP tests](../../tests/identity-otp.test.ts) exercise lifecycle boundaries.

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
pnpm exec tsc --noEmit
```

The focused tests should pass. Invalid policy settings or an invalid server date throw errors. Invalid/future user DOB produces INVALID_DATE_OF_BIRTH; a valid DOB outside the inclusive range produces AGE_OUTSIDE_POLICY. These are internal decisions, not HTTP status codes yet.

For a full walkthrough, modification exercise and verification record, see [the registration-age lesson](../../learning/services/identity/01-registration-age-policy.md). Change policy inputs rather than rewriting birthday logic to support a different range. Keep tests and documentation aligned with any approved calendar-rule change.

## OTP development increment

Create one InMemoryEmailOtp instance and reuse it across calls. issue(email) returns internal delivery digits and expiry, or a cooldown decision. verify(email, code) returns success once or an internal denial reason. The defaults are six digits, five-minute validity, five failed attempts and a 60-second resend cooldown. Replacement invalidates the previous code and resets attempts; repeated identical digits are regenerated with bounded retries. No extra dependency was added.

Records contain keyed hashes, not plaintext codes; the secret is random per instance. The issued code is sensitive internal output for a future delivery adapter and must never reach an HTTP response or log. Input is trimmed but full email validation and shared account case-normalization rules belong to the HTTP/account integration. Timestamps are epoch milliseconds, so expiry is independent of calendar timezone.

This store is for local development/tests: restarting loses challenges, replicas do not share state, records have no automatic cleanup and a resend resets the per-code attempt budget. Before public exposure, add durable atomic consumption, account/IP abuse controls, bounded retention, delivery failure handling and production fixture guards. No registration endpoint uses this class yet. See [the OTP lesson](../../learning/services/identity/02-otp-lifecycle.md) for the implementation walkthrough and staged rollout.

Verified locally on Node 22.14.0: 20 OTP tests and 30 age-policy tests pass, root TypeScript checking passes, and focused OTP lint passes. Node 24 CI and external integrations remain pending.
