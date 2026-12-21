# MO-A01 — what I built and how to study it

## The goal

Replace the mobile placeholder with email-code sign-in/registration. A valid
member session opens the group list, which can hand off to group/photo/map
screens. The phone calls the gateway; it never talks directly to a database.

## Follow the flow

1. `App.tsx` reads public configuration and constructs one API/controller.
2. `LoginShell.tsx` collects email and optional registration details.
3. `requestCode` posts the email. A successful response opens the code screen.
4. `verify` posts email/code/profile. A session is stored privately in memory.
5. `loadGroups` sends the access token in the Authorization header.
6. The group list opens a selected group and its navigation slots.
7. An expired session refreshes once when possible. Logout immediately removes
   local tokens and attempts server revocation.

## Files changed

| File | Responsibility |
| --- | --- |
| `App.tsx` | Connect configuration, API and screen/controller |
| `features/auth/config.ts` | Explicit mock/gateway URL rules and production guards |
| `features/auth/api.ts` | HTTP requests, response validation, safe errors and deadlines |
| `features/auth/controller.ts` | OTP/session state, refresh, pagination and stale-request protection |
| `features/auth/LoginShell.tsx` | Accessible form, code and group-list UI states |
| `features/shell/GroupScreen.tsx` | Overview/photos/location slots for other owners |
| `../../tests/mobile-auth.test.ts` | API and state-transition tests |
| `README.md` | Setup, handoff, troubleshooting and remaining evidence |
| `../../README.md` | Links this guide from the project start instructions |
| `../../AGENTS.md` | Records feature-branch, study-note and local-only agent rules |

## Three things to understand

An access token authorizes requests. A refresh token obtains a replacement
session; it must rotate rather than be reused forever. Both remain in memory in
this increment, so closing the app signs the user out.

An async request can finish after sign-out. The controller increments a revision
when the flow changes and ignores responses from an old revision. This prevents
a delayed group response from restoring private screens.

A fixture proves the client flow, not a real account. The existing mock sends no
email and accepts any six-digit code. Identity owns real codes, age eligibility
and sessions; Groups owns current membership. Check those integrated services
before marking full acceptance Done.

On 19 December, `pnpm check` passed all 23 tests (17 mobile), Android bytecode
export passed, and the real local HTTP mock flow reached the group list and
logged out. The initial run used Node 22.24.0. Full checks, Android export and
the HTTP walkthrough were repeated successfully under portable Node 24.24.0.
The existing installed runtime was not replaced.

Mobile/device testing is **Pending**, postponed by Mohan on 19 December.
Emulator setup was stopped before downloading its tools/image or creating a
device. Real provider integration, hosted CI and peer review still need evidence.

PR preparation moved the project README link away from Media's insertion point.
This prevents an otherwise unnecessary conflict when the two feature branches
are integrated; the test merge is clean and login behavior is unchanged. All six
container builds and shared TLS/gateway transport checks pass. The prepared
PR title/body and all eight metadata-validator self-tests pass. Hosted CI and
independent review are still required after manual publication.

Run `pnpm check`, then follow the [run guide](README.md) for the Android/mock
walkthrough and real-service handoff. The tests exercise failure and race cases;
device UI evidence must still be collected separately.
