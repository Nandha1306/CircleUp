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

## Joining with an invite link

The circles home and the New group form both draw `parts.join` under "Join with a
link", so a person with no circle yet can paste an invitation. Only one of the two
is on screen at a time, and `Groups.tsx` holds the typed text, so it is kept when
moving between them.

`parts.join && ...` means "draw this only when there is a join form". The app
passes `null` when it was opened from a link, because the form is already at the
top; the heading then disappears with it.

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

Mobile testing resumed on 20 December at Mohan's request. Node 24 full checks
passed again (23 tests, including 17 mobile), as did the actual HTTP mock flow
and Android Hermes export. Native Android compilation started with Java 21;
Gradle's interrupted archive was recovered and its official checksum verified.
WHPX hardware acceleration is usable. A physical Android 36 ARM64 phone was
connected and authorized, so emulator downloads were paused. SDK/NDK and the
exact AAPT2 tool were recovered, and Kotlin/Java compilation passed; Windows
CMake/Ninja packaging failed with long-path warnings and `build.ninja still
dirty after 100 tries`. The proposed shorter-path move did not succeed or alter
the worktree. No APK installation/native UI pass is claimed.

Mohan deferred mobile testing again on 20 December. Build daemons and local
test servers are stopped; partial downloads/caches stay ignored for resuming
later. Fix the Windows native-build path/tool issue before device acceptance.

Follow-up files: `README.md` records the verification/setup and pending native
checks; the root `.gitignore` excludes generated `apps/mobile/android/` native
output, caches and debug signing material. Expo prebuild is local build setup,
not a change to the login feature. The generated default package configuration
was restored; no app identifier was chosen silently for release.

Real provider acceptance awaits the DevOps handoff, which Mohan confirmed is
not available. Native UI, keyboard/autofill, TalkBack and lifecycle checks stay
Pending until a booted emulator/device actually runs the app. New commits stay
local; no push or new PR is authorized.

PR preparation moved the project README link away from Media's insertion point.
This prevents an otherwise unnecessary conflict when the two feature branches
are integrated; the test merge is clean and login behavior is unchanged. All six
container builds and shared TLS/gateway transport checks pass. The prepared
PR title/body and all eight metadata-validator self-tests pass. Hosted CI and
independent review are still required after manual publication.

Run `pnpm check`, then follow the [run guide](README.md) for the Android/mock
walkthrough and real-service handoff. The tests exercise failure and race cases;
device UI evidence must still be collected separately.
