# 01 · NA-A01 → NA-A02: understand the complete flow and changes

[Previous: TypeScript and framework basics](00-reading-typescript.md) · [Course index](README.md) · [Next: Startup and HTTP](02-startup-and-http-flow.md)

**Study goal:** Connect NA-A01 to NA-A02 before studying details. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


## What you are learning

First understand what happens to a request, then read the files implementing each step. NA-A01 established OTP verification and eligible account creation. NA-A02 extended successful verification into a durable login, then added refresh/logout and private join eligibility. This guide explains the relationship; the numbered lessons contain the detailed code.

Read [TypeScript basics](00-reading-typescript.md) if the syntax is unfamiliar, then study this guide before opening all the source files. A function is a named operation; a method is a function on an object/class. A service coordinates business decisions; a repository reads/writes storage; a transport translates HTTP or gRPC requests/responses. These are our responsibilities, not extra frameworks.

## What each task contributed

| Area | NA-A01 established | NA-A02 added or changed |
| --- | --- | --- |
| OTP request | Six-digit code, protected record, expiry, cooldown and fake mailbox | Same rules reused; this is still fake email delivery. |
| Registration | Validate new profile and age; save account and consume code atomically | Create the initial session/refresh generation in that same transaction. |
| Session response | Explicit unsigned, zero-lifetime fixture | Configured demo now signs access JWTs and issues a durable refresh credential. Isolated old tests may still inject fixtures. |
| Persistence | Migration 001: accounts, challenges and global registration policy | Migration 002: sessions and refresh_credentials; versioned runner applies each once. |
| Session callback | Synchronous response function taking the verified account | Awaitable function also receives a SessionWriter on registration's connection. |
| Subsequent access | No real authentication implemented | JWT verification plus active stored family checks in Identity. Other APIs need explicit integration. |
| Refresh/logout | Not implemented | One-use rotation, committed replay revocation, per-login logout, web/mobile transport. |
| Timezones | Registration evaluates trusted UTC calendar date | Registration stays UTC; Groups' join request supplies its own validated IANA policy zone. |
| Service communication | Contact proposal and shared proto | Identity eligibility listener and actual Groups-client interoperability over mTLS. |
| Local setup | Database URL and OTP secret | Add signing files, issuer/audience/key ID, exact HTTPS origin and private RPC certificates/fingerprint. |

## Learn these data objects before following the calls

| Object | Example meaning | Where it lives |
| --- | --- | --- |
| OTP challenge | Protected code record with expiry, attempts and consumed flag | Memory adapter in unit tests; PostgreSQL in connected registration. |
| OTP email | Recipient, plaintext code and expiry for delivery | Fake mailbox memory only; not a public API or persistent inbox. |
| Account | Person's UUID, verified email and private profile/DOB | Identity PostgreSQL accounts table. |
| Session family | One login on one device, with absolute expiry and revocation | sessions table; another login gets another family ID. |
| Refresh generation | One random credential issued during that login | Client holds usable value; database holds digest/expiry/used state. |
| Access JWT | Signed account/session/contact claims with short expiry | Delivered as agreed web cookies/mobile response; verified with trusted configuration. |
| Eligibility decision | Whether account satisfies Groups' supplied age policy | RPC result includes only eligible and policyVersion, never DOB. |

Do not confuse a calendar date (DOB) with an instant (OTP expiry). Do not confuse an in-memory object change with a committed database write. Do not confuse a TypeScript interface with runtime HTTP validation.

## Flow A: startup happens once

```text
pnpm run identity:demo
 → cli.ts selects demo and sets guarded local flags
 → server.ts creates Identity's pool
 → bootstrap.ts validates config and composes providers
 → check migrations, load signing keys, start private mTLS RPC
 → register HTTP schemas/handlers/hooks
 → listen on local HTTP 8101; eligibility uses private 9101
```

This creates reusable objects; it does not issue a code just because the server started. Read lesson 02 next for actual startup blocks and their explanations. Migration is a separate command; a missing schema should fail startup rather than silently recreate data.

## Flow B: request an OTP

Example input is email ana@example.org. The configured demo uses the database path, not InMemoryEmailOtp.

1. routes.ts validates the actual JSON; the TypeScript Body type alone cannot do that.
2. RequestEmailOtp.request calls RegistrationService.issue and awaits it.
3. The registration repository begins a transaction and locks the canonical email, including when it has no row yet.
4. Shared OtpRules checks cooldown and prepares new digits plus a protected challenge. The repository saves that record and commits.
5. The coordinator calls the fake mailbox's send method. Only after this completes does the route return 202 accepted:true.
6. No account is created yet. Plaintext digits go to the trusted mailbox object, not the request response.

The meaningful order is save/commit → deliver. Delivery can fail after potentially sending a message, so the committed challenge and cooldown are retained. A durable outbox/retry system is later work. [Lessons 03](03-otp-lifecycle.md) and [04](04-fake-mailbox-delivery.md) explain the actual methods and tests.

## Flow C: verify, register and create a login

Example: actual issued code, DOB 2000-01-01, name Ana, region IN and consentVersion v1. Example digits in docs are not universally accepted credentials.

1. Runtime schema and allowed-property checks reject invalid input. Session-enabled requests also validate explicit browser/mobile context before changing account/session state.
2. RegistrationService.verify opens the email-locked transaction, reads the challenge and asks OtpRules to verify it.
3. A correct code marks the mapped JavaScript object consumed. PostgreSQL has not yet saved consumption.
4. For a new account, validate profile, read Identity's global policy and compute completed age using the trusted UTC date. Reject an ineligible profile; existing accounts skip profile creation and are not overwritten.
5. Insert the eligible account. Await the session callback with this transaction's writer. Create a login family, sign its access token and insert the first refresh digest.
6. Mark stored OTP consumption and COMMIT. Only then does the route return the result through web/mobile transport.

This actual line in registration/service.ts is the bridge between the tasks:

```ts
const result = await session({ ...account, emailVerified: true }, transaction);
```

Code meaning: call the supplied session function, copy account fields with object spread, add the verified-email flag, pass the same transaction and await the result. Logic meaning: initial login persistence must succeed atomically with account creation and OTP consumption. If signing/storage/later work fails, roll back all of them. A separate connection committing the session first could leave partial state. Lessons 05–07 explain each piece in detail.

## Flow D: refresh, replay and logout

An access token normally lasts 15 minutes. A login family normally lasts an absolute 30 days. Suppose account A has family S, with refresh R1, plus another device family T.

```text
refresh R1 → lock S → validate unused/unexpired → mark R1 used + insert R2 → COMMIT
replay R1  → lock S → see used timestamp → revoke S → COMMIT → return 401
use R2    → S is revoked → return 401
use T     → unrelated family, remains active if otherwise valid
logout S  → verify JWT + active S → persist revocation → clear browser cookies
```

The replay error is thrown after the transaction commits; throwing before commit would undo its own revocation. Two concurrent refreshes are serialized, so the loser detects reuse and revokes S. Clients must serialize refresh calls. A valid signature alone does not establish that a family is still active. Read lesson 07 for every method, cookie choice and failure branch.

## Flow E: Groups asks about eligibility

Groups sends userId, policyVersion, minimumAge, maximumAge and scopeTimeZone over private mTLS. Identity verifies the transport caller, validates input, chooses today's calendar date in that policy zone, reads DOB privately and reuses the age calculation. It returns eligible and Groups' requested policyVersion. It does not compare that revision to the unrelated registration-policy revision.

At 2026-12-19T20:00:00Z, UTC still says December 19 but Asia/Kolkata says December 20. A December 20 birthday therefore has a different completed age. The policy chooses the zone; country/profile region does not automatically choose it. Read lesson 08 for the actual date formatting, SQL, TLS authorization and status mapping.

## Follow failure paths, not only the happy path

| Failure | Important state outcome | Why |
| --- | --- | --- |
| Correctly shaped but wrong OTP | Save attempt count, commit, then return 401 | Throwing inside would erase attempts. |
| Correct OTP but invalid new-account age | Roll back account/session/consumption | Eligibility is part of the same atomic signup decision. |
| Session signing/storage fails | Roll back signup and code consumption | Do not leave an account/login half-created. |
| Refresh generation reused | Commit family revocation, then return 401 | The protection must survive the denial response. |
| Another trusted TLS workload calls Identity | Reject before DOB lookup | CA trust authenticates a certificate; the Groups pin authorizes the intended workload. |
| Eligibility dependency fails or caller deadline expires | Groups cannot treat failure as permission | A missing decision must fail closed. |

## Your reading/checkpoint routine

For each block, explain two things separately: **code** (what the syntax/statements do) and **logic** (what project rule it enforces and why the order matters). Then record input → decisions → output, any database/message changes, what fails and which test demonstrates it. Reuse lesson 00 for repeated syntax instead of memorizing imports.

After completing the sequence, explain these five flows without opening the guide. Then point to the function you would change for an OTP limit, age rule, refresh lifetime, cookie decision or eligibility condition. Lesson 09 records actual verification; lesson 10 is the completed task checklist and remaining integration boundary. Local tests, fake delivery and production deployment are different statuses.


---

[Previous: TypeScript and framework basics](00-reading-typescript.md) · [Course index](README.md) · [Next: Startup and HTTP](02-startup-and-http-flow.md)

## NA-A03 extends the revocation branch

Before: logout/replay updated only Identity's stored session. Now: the same transaction also records a durable event; a separate publisher delivers it and Realtime commits a receipt plus a revoked-session projection. HTTP remains independent of broker availability. Follow [design/status](11-outbox-and-deduplication-plan.md), [producer code](12-outbox-code-and-logic.md), [shared transport](../../shared/01-durable-events.md), then [consumer code](../realtime/01-revocation-consumer.md). NA-A04 will use that projection for socket flows.
