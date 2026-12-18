# Identity service

Identity owns registration-age checks, email verification and sessions. The current implementation increment adds only a calendar-based age policy module. HTTP registration, OTP, persistence, policy administration and sessions remain unimplemented.

## Current files and flow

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
pnpm exec tsc --noEmit
```

The focused tests should pass. Invalid policy settings or an invalid server date throw errors. Invalid/future user DOB produces INVALID_DATE_OF_BIRTH; a valid DOB outside the inclusive range produces AGE_OUTSIDE_POLICY. These are internal decisions, not HTTP status codes yet.

For a full walkthrough, modification exercise and verification record, see [the registration-age lesson](../../learning/services/identity/01-registration-age-policy.md). Change policy inputs rather than rewriting birthday logic to support a different range. Keep tests and documentation aligned with any approved calendar-rule change.
