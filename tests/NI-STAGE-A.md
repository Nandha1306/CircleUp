# Stage A regression evidence

Niviya owns reruns. Nandha reviews. Record the candidate SHA, platform, outcome,
and sanitized evidence for each run. Keep OTPs, tokens and personal data out of logs.

| Story | Local coverage | Remaining acceptance |
| --- | --- | --- |
| NI-A01 | [Chrome navigation](acceptance/groups-shell.mjs) passed with Groups and Park fixtures | Pavi and Niviya verify authenticated Groups and Maps outside demo mode |
| NI-A02 | [PR #3](https://github.com/Nandha1306/CircleUp/pull/3) separate from this branch. Niviya verified all four Swagger endpoints, PostgreSQL persistence, Docker runtime and cleanup on 20 Dec. Separate worker fixture acknowledged four events with two receipts and two messages. | Nandha supplies verified access and OTP resolution, Pavi resolves invites, Niviya connects stream and provider and tests replay |
| NI-A03 | [Chrome and Identity](acceptance/identity-browser.mjs) passed signup, cookie rotation and logout on temporary PostgreSQL 16 with fixture mail and certificates | Nandha enables admin MFA and trusted gateway origin. Retest on target PostgreSQL 17 |
| NI-A04 | [Render tests](browser-render.test.ts) cover all four domains | Validate real scope and access rules with each owner |
| NI-A05 | [Browser journey](acceptance/browser.mjs) simulates conflict, retry, denial and audit | Compare persisted versions and actual history with owner data |
| NI-A06 | Browser fixture and local Identity paths use separate environments | Mohan and Niviya repeat on Android and web with shared data |
| NI-A07 | Repeat pnpm check and the three Chrome scripts per [setup](../packages/browser/README.md) | Record skipped suites separately and rerun on integrated release |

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

- [PR #7](https://github.com/Nandha1306/CircleUp/pull/7) at 2ce4eee.
  Integration blocker against Identity on release at 142825f.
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

Show local Identity with the fixture mailbox. Label Groups, Maps, admin
and inbox demonstrations as fixtures. Demonstrate the offline worker
separately from the browser. Do not claim verified live delivery or
cross-platform acceptance until the run sheet passes on a shared candidate.

Niviya must recheck the PR heads before posting findings and capture
redacted demo evidence. Review notes are local only.
