# 05 · Registration-age policy

[Previous: Delivery](04-fake-mailbox-delivery.md) · [Course index](README.md) · [Next: Durable registration](06-durable-registration.md)

**Study goal:** Explain calendar dates, inclusive bounds and the UTC decision. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


This is the first small part of NA-A01. It answers: given a DOB, a calendar date and an age range, may this person register? It does not implement OTP, registration endpoints, accounts, tokens or database storage.

## Follow the files

Read [the implementation](../../../services/identity/src/registration-age-policy.ts), then [its tests](../../../tests/identity-registration-age.test.ts). The [service README](../../../services/identity/README.md) contains commands and operational limitations. The field names follow IdentityPolicy in [OpenAPI](../../../docs%20v2/openapi.json).

## Types before behavior

An interface describes an object's expected fields. RegistrationAgePolicy requires two numbers. TypeScript's number type also permits fractions, NaN and Infinity, so runtime checks are still necessary. readonly prevents ordinary TypeScript assignment; Object.freeze also prevents changing the development defaults at runtime. Neither establishes approved production policy.

export makes a value or function available to other files. A function with return type void completes without returning a useful value. validateRegistrationAgePolicy throws an Error for invalid configuration so the caller cannot silently use a broken range.

RegistrationAgeDecision is a union, written with |: either eligible is true, or it is false with a reason. A caller can check eligible before accessing reason. DOB and age are deliberately absent from the returned object to reduce unnecessary disclosure.

## Function-by-function walkthrough

1. validateRegistrationAgePolicy requires safe whole numbers, a positive minimum and maximum >= minimum. Equal limits are valid: 18–18 permits anyone whose completed age is 18.
2. parseCalendarDate requires exactly YYYY-MM-DD. split separates components and map(Number) converts strings into numbers. It checks month lengths explicitly because JavaScript Date can roll invalid days into the following month. Leap years are divisible by 4, except centuries unless divisible by 400. Invalid input returns undefined, meaning no valid calendar date exists.
3. checkRegistrationAge first validates configuration and the supplied asOfDate. An invalid server date throws because it is not the user's mistake. Invalid or future DOB returns a user-data denial. Fixed-width valid date strings can be compared chronologically.
4. The function subtracts birth year from current year, then subtracts one if this year's birthday has not happened. It compares completed age against both inclusive limits. It returns a minimal decision with no side effects.

This is synchronous code: there is no asynchronous work, await, network or database call. Passing today's date explicitly makes the function deterministic: identical inputs always produce the same result.

## Worked example

On 2026-12-18, someone born on 2008-12-19 is still 17: 2026 - 2008 - 1. They fail an 18 minimum. Someone born on 2008-12-18 is exactly 18 and passes. Someone who is 90 passes a maximum of 90; someone turning 91 today fails.

```ts
// Supply the applicable policy and an agreed calendar date; do not derive it from client input.
const result = checkRegistrationAge('2008-12-18', '2026-12-18', {
  registrationAgeMin: 18,
  registrationAgeMax: 90,
});
// result is { eligible: true }.
```

February 29 birthdays advance on March 1 during non-leap years in this implementation. This convention and production age limits need confirmation. The caller must select the correct policy timezone before constructing asOfDate; using a UTC date blindly can shift the birthday boundary for local users.

## Timezone rollout: current and planned

| Stage | Status | Approach and limitation |
| --- | --- | --- |
| Calendar age function | Implemented | Accepts asOfDate from its caller. It does not read a clock or convert timezones. Existing tests use explicit calendar dates. |
| UTC registration date | Implemented in PostgreSQL registration (lesson 06) | Derives asOfDate from the trusted server instant in UTC. All users share one birthday cutoff at 00:00 UTC, which can differ from their local birthday. Boundary tests cover just before and at UTC midnight. |
| Regional IANA timezone support | Planned extension | Resolve an explicitly configured policy timezone, such as Asia/Kolkata or America/New_York, on the server and convert the same instant to that zone's calendar date. Country alone is insufficient for countries with several zones. UTC is also a valid timezone choice; the extension is support for regional zones, not a new date-storage format. |

Implement the regional extension when the product's registration-region/residence rule and policy timezone configuration are agreed, before claiming local-birthday eligibility. Do not trust an arbitrary device timezone as proof of residence or eligibility. Keep DOB as a date without timezone and OTP/session expiry as exact timestamps.

When either planned stage is implemented, update this table and the service README in the same change. Add tests around UTC/local midnight, the date line and relevant daylight-saving transitions. Record the policy version/timezone used for decisions without exposing DOB. Review the eligibility impact on in-progress registrations before changing the cutoff; avoid retroactively rejecting accounts without an agreed migration rule.

The age calculation stays unchanged: timezone conversion belongs at the boundary that constructs asOfDate. Lesson 06 verifies UTC integration; regional IANA conversion remains unimplemented and unverified.

## Test and troubleshoot

Run pnpm exec vitest run tests/identity-registration-age.test.ts from the root. Fixed dates remove dependence on your machine's clock. Tests cover exact birthdays, invalid dates, leap years, changed policy inputs and configuration errors. No sleeping or fake-clock library is necessary for this pure function.

If a DOB is rejected unexpectedly, inspect its exact format, whether it is in the future and whether the birthday has occurred as of the supplied date. If the function throws, inspect server configuration and asOfDate. Do not add DOB logging to diagnose real users.

## Make a change independently

To try a minimum of 21, pass { registrationAgeMin: 21, registrationAgeMax: 90 } in a new test. Use a DOB one day before its 21st birthday and another exactly on the birthday. Expect denial then acceptance. You should not need to change the age calculation. Scoped updates are implemented in [lesson 13](13-scoped-policy.md). Regional timezones remain a planned extension.

Exercise: add a test for a policy of 18–18 and prove that an 18-year-old passes while a 19-year-old fails.

Explain aloud: Why is dividing milliseconds by 365 days incorrect? Why do types not replace runtime checks? Why does invalid configuration throw while an invalid DOB returns a decision? Why does the function receive today's date? Where should timezone selection happen?

## Verification record

Verified locally: all 30 focused Vitest cases passed, root TypeScript checking (tsc --noEmit) passed, and ESLint passed for the new module and test file. git diff --check found no whitespace errors. The local runtime was Node 22; the project targets Node 24, so hosted verification on that version remains pending. HTTP, database and production enrollment behavior are not verified by these unit tests.


---

[Previous: Delivery](04-fake-mailbox-delivery.md) · [Course index](README.md) · [Next: Durable registration](06-durable-registration.md)
