# Stage A regression evidence

Niviya owns reruns. Nandha reviews. Record the candidate SHA, platform, outcome,
and sanitized evidence for each run. Keep OTPs, tokens and personal data out of logs.

| Story | Local coverage | Remaining acceptance |
| --- | --- | --- |
| NI-A01 | PR #18 merged. Web navigation uses service-owned routes. Chrome loaded Groups and Park from local Fastify handlers with real membership RPC and PostgreSQL. | Pavi and Niviya replace demo principals with verified sessions and test deployed maps |
| NI-A02 | PR #3 merged. [PR #26](https://github.com/Nandha1306/CircleUp/pull/26) verified signed requests, four routes, replay, retries, preferences and device ownership. | Nandha and Pavi supply delivery events and private lookup. Ishwarya provides provider access. Niviya verifies delivery and outage recovery |
| NI-A03 | [Identity browser](acceptance/identity-browser.mjs) passed signup, secure cookies, rotation and logout on PostgreSQL 17 with test mail. The refreshed bearer authorized a persisted inbox read. | Nandha enables MFA and trusted routing. Verify negative admin cases with a real member |
| NI-A04 | [Render tests](browser-render.test.ts) and intercepted saves cover four domains. Chrome saved and reloaded Groups and Location global policies via real owner handlers using local demo authorization. | Nandha and Mohan expose Identity and Media policy stores in the shared candidate. Verify scoped access on all four |
| NI-A05 | PostgreSQL history rows verified for Groups and Location. Location integration covered stale version, scoped edits, disable and re-enable. [Admin journey](acceptance/browser.mjs) simulates the audit feed. | Owners expose authenticated history. Niviya compares actor, reason, version and timestamp against the returned feed |
| NI-A06 | Chrome member and admin journeys include network loss and denial. PR #7 passed 17 mobile unit tests and Android JS export. The read-only emulator booted without CircleUp or Expo. No native acceptance result. | Mohan and Niviya require a compatible installed app, gateway and OTP mailbox for device journeys |
| NI-A07 | Signup, notification, invite and map handler checks passed in separate local setups. | Pavi and Mohan demonstrate device latency, real invitations, albums, upload and quota on one shared release. Niviya retests and records timing |
| NI-A08 | Reviewed mobile and Media source below. Local evidence captured on 21 Dec. | Niviya records the final decision with all owners at 18:00 IST. GitHub peer review submission and deployment video remain pending |

## 21 December validation

- [PR #19 CI](https://github.com/Nandha1306/CircleUp/actions/runs/50720125992) passed after retargeting to release. Candidate 37172d1 plus release 3b796ca passed 156 tests with 52 skipped.
- [PR #26 CI](https://github.com/Nandha1306/CircleUp/actions/runs/50721564519) passed all 12 jobs including the image build. At 3518152, pnpm check with GROUPS_TEST_URL passed 155 tests. All 50 skipped cases passed in dedicated runs of 23 Identity, nine event and 18 Realtime tests. These suites include synthetic accounts and RPC fixtures.
- The inbox Chrome run composed #19 assets with #26 routes in a test server using separate databases and temporary keys. A seeded item became read after refresh. HTTP 204, the rendered article and the PostgreSQL flag all agreed. The local map and policy runs used #22 assets, intercepted HTTP routing into owner handlers, local test identities and temporary PostgreSQL 17. No live APISIX, admin MFA, external email or deployed Android result follows from these checks.

The original combined workspace passed 45 tests at 14:17 IST on 20 Dec 2026
according to Niviya. That count applies only to that earlier workspace.

## Candidate run sheet — all live cases pending

Run each applicable flow on web and Android, including empty data, denied
access, network loss and recovery. Admin controls are web only.

1. Register with valid consent and email. Reject an expired code, replay
   and an ineligible profile. Verify login, refresh and logout. Confirm
   a signed-out user loses access. Deny members at admin endpoints.
2. Create an email invitation. Replay the event and verify a single email.
   Accept on the other platform. Check duplicate acceptance and revoked membership.
3. Load an empty inbox, paginate without duplicates and mark read twice.
   Reload and confirm persistence. Verify another account cannot mutate it.
4. Share location, view it on the second device, then stop and verify removal.
   Deny location permission and check the disabled-policy state.
5. Reserve and upload an image, view it on both platforms, reject oversize
   uploads and confirm disabled Media cannot issue a new reservation.
6. Verify admin TOTP. Load global, region and organization scopes. Save
   each owner separately. Deny an unauthorized scope. Race two edits and
   expect a conflict on the stale version. Verify the audit actor, reason
   and timestamp. Disable one feature, confirm other domains still work
   and restore the original policy with its latest version.

## Mohan review — local notes only

- [PR #7](https://github.com/Nandha1306/CircleUp/pull/7) at 649367e.
  Integration blocker against Identity on release at 3b796ca.
  apps/mobile/features/auth/api.ts lines 59–60 omit X-CircleUp-Client.
  services/identity/src/sessions/transport.ts lines 22–30 require mobile
  without browser cookies or Origin. Mohan should set the mobile header
  for verification, refresh and logout and assert it in transport tests.
  Confirm on Android with the session-enabled Identity service.
- [PR #2](https://github.com/Nandha1306/CircleUp/pull/2) at dd80b92.
  services/media/src/reservations.ts rechecks feature enablement and
  image limits before replay. services/media/src/server.ts constructs
  the store and access adapter only in demo mode. Real membership,
  scoped admin access and storage remain integration dependencies.
  Mohan should demonstrate authorized and denied reservations with the
  real adapters before counting this as end-to-end evidence.

## Demo decision

Current recommendation is to hold final acceptance. Show local Identity with the fixture mailbox. Label the demo accounts, seeded inbox and simulated MFA. Demonstrate the offline worker
separately from the browser. Do not claim verified live delivery or
cross-platform acceptance until the run sheet passes on a shared candidate.

Niviya must recheck the PR heads before posting findings and capture
redacted demo evidence. These source findings are recorded in this evidence PR. They do not represent a GitHub approval.
