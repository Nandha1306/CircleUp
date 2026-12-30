# Pavi combined-release acceptance - 30 December 2026

Tested release: **250b2a19d7ed25c8ecba78f99d29fd8744b7a95d**.
Worktree: `.worktrees/pavi-combined-acceptance-250b2a1`.
Branch: `test/pavi-combined-release-acceptance` (no product changes/commits).

## Integrated commits and privacy resolution

All actual GitHub merge commits were verified reachable from fetched origin/release:

| PR | Actual merge commit |
| --- | --- |
| P1/F6 #171 | 78aa436974f68f9d323f020e8964e996209aab27 |
| F4 #167 | 02fceb43a29baed73405e4920e7e96cc4fb2226c |
| P2 #170 | 4ce879a3228ba73e25ad7b77285e9470121bfe21 |
| F5 #164 | f1898ecd6bd9365798acb432a388d2ec4f64d58f |
| P3 #165 | ee58005bc6e8ff00dd57a002eb3170381493e1e9 |
| P5 #166 | 1463c8c9fd31469261f9da3652eb472cfc089844 |
| F7 #172 | 7456df05adcc6e553303457dd251ef846fb7ff2d |
| V3 #168 | 05723ee1e7f84b455726711140afbd1a05a6a444 |

Actual integrated `services/notifications/src/erasure.ts` already retains both
privacy paths: child/guardian parent-lock deletion AND ended/anonymized caller/
callee tombstones, plus existing device deletion/cascade, in one transaction.
No prepared product patch was blindly applied; no cleanup defect was found.
Lead integration commits 34e2afc/e4b2cf3/250b2a1 include the 009 fixture and UI hook/
tab fixes. Preserved them. Added only the prepared joint erasure test locally to
`tests/call-push.test.ts`; uncommitted, not a new product feature.
Test file SHA256: 08c6d157381111f47926f91e8b897f5e1bbdbaed77630c2287899fb9ef2a020a.

## Actual execution results

**89 distinct executed Vitest cases have final PASS, 0 final FAIL**, across focused
runs. This counts source-file/full-test-name once and retains original failures;
it does not imply a single all-green full-suite run. Three migration checks are
reported separately. Unrelated cases were skipped, not accepted.

| Evidence JSON under `.tmp/combined-acceptance/` | Actual result and scope |
| --- | --- |
| erasure-results.json | **3 PASS**, 27 skipped: joint lock/call privacy, recipient receipt cascade/tombstone replay, Notifications account erasure |
| combined-ui-results.json | **14 PASS**: P2 report4, phone event-call6, F5 confirmation4; SDK/component simulations |
| guardian-browser-results.json | **2 PASS**: real Identity/PostgreSQL/Chrome; teen waiting/signup, explicit parent consent, refresh activation, decline/closed/expired request retry; separate contexts |
| combined-privacy-results.json | **20 PASS**: V3 locks10, P2 signed-admin HTTP/mTLS/database6, F4 school ownership4 |
| integrated-story-results.json | **3 PASS**, 4 skipped: actual signup/recipient-bound invite/native-controller snapshots; parent account+circle approval/withdrawal/dashboard API; member refusal at admin routes |
| export-delete-results.json | **12 PASS**, 6 skipped: own-data isolation across eight services; scheduled/cancelled deletion, session refusal, erase coordination, code reuse and ordinary Groups succession |
| admin-adulthood-results.json | Historical **3 PASS / 1 FAIL**, 9 skipped: policies validation/history/restore and adulthood boundary pass; filtered repeat case lacked prior baseline fixture |
| adulthood-focused-retry.json | **2 PASS**, 9 skipped: required baseline initialization and the failed repeat/restart case; no Identity source change |
| admin-groups-results.json | **4 PASS**, 2 skipped: scope/list, unauthorized denial, audited idempotent disable/restore, membership/ownership preservation |
| live-web-results.json | **1 PASS**, 6 skipped: actual web login/invitation/Location snapshot and expired-cursor recovery without manual refresh |
| feature-toggle-results.json | **10 PASS**: actual chat-policy HTTP/storage1; web/phone availability/tab/active-call preservation9 component simulations |
| arrival-integrated-results.json | **5 PASS**: actual Identity/Groups/Location/Notifications inbox; sender exclusion/dedupe/mute/block/suspension/stop, class visibility and parent consent withdrawal, own export |
| calls-api-results.json | **6 PASS**, 15 skipped: PostgreSQL/Calls API with fake LiveKit; availability/start/join/leave/end/decline/outsiders/one-active-call/expiry |
| calls-admin-policy-results.json | Historical **2 PASS / 1 FAIL**, 2 skipped: restore and scope pass; filtered stale case lacked India history seeded by earlier case |
| calls-admin-policy-retry.json | **2 PASS**, 3 skipped: required history initialization and failed stale/unknown-version case |
| migration-results.json | **3 PASS** separately: actual integrated full 11-file Notifications migration inventory, fresh-all, late009, late010; replay is no-op and both tables/ledger records present |

Focused ESLint, root/mobile `pnpm typecheck`, and final `git diff --check`: **PASS**.
A local extra EOF blank line was removed from the new test; no runtime rerun needed.
The first failed adulthood/Calls-history attempts remain FAIL in their original
JSONs; successful prerequisite-aware retries do not relabel them. Both test files
have order-dependent fixture assumptions when run with filters. Owner handoff:
Nandha; no confirmed product defect or unauthorized Identity/Calls test rewrite.

The real-web test logs proxy errors for services absent from its narrow fixture
(e.g. inbox/events/calls). Its asserted login/invite/map flow passes. Do not claim
those missing-service journeys were accepted from that browser run. Screenshots:
`a05-member-live.png` (invite masked) and `guardian-consent-browser.png`.

## Assigned story status, with scope

| Story | Current automated acceptance | Remaining acceptance |
| --- | --- | --- |
| US001/002 registration | **PASS** actual signup/Chrome teen+parent flows, limited waiting session | Final physical phone registration **NOT TESTED** |
| US003 parent consent | **PASS** explicit consent, separate contexts, activation and withdrawal | Physical phone UX **NOT TESTED** |
| US007 turning18 | **PASS** UTC boundary/parent access and idempotent event checks after prerequisite-aware retry | Final notification/phone observation **NOT TESTED**; real email not authorized |
| US008 export/delete | **PASS** service data isolation, deletion lifecycle/session/code coordination | Full final UI download/delete journey **NOT TESTED** |
| US009 parent dashboard | **PASS** real parent-only children/circle API visibility and revocation | Full Family dashboard phone UI **NOT TESTED** |
| US010 circle approval | **PASS** parent-only account/circle approval and immediate withdrawal/session denial | Phone hand journey **NOT TESTED** |
| US012 guardian replacement | **BLOCKED** Nandha N3/Identity011 absent from tested release | Requires owner source/integration; unlink/relink is not replacement acceptance |
| US036/038 Calls | **PASS** selected API/DB lifecycle with fake LiveKit; P5 SDK/navigation evidence | Physical group target8/direct media **BLOCKED** on devices/build |
| US039 network recovery | **PASS** real browser Realtime expired-cursor recovery | Physical call Wi-Fi/audio continuity **BLOCKED**; different subsystem |
| US051 rules | **PASS** policy validation/history/restore/scope checks | Final Admin UI walkthrough **NOT TESTED** |
| US052 toggles | **PASS** chat enforcement and component tab/active-call behavior | Final device toggle walkthrough **NOT TESTED** |
| US054 group management | **PASS** scoped admin management/restore, F4/F5 combined regressions | Full final Admin UI walkthrough **NOT TESTED** |

P3 parser/build-config and P4 fourteen existing checks retained, not unnecessarily
rerun: those source paths have no new combined conflict. Niviya P5 25/25 remains
reviewer-reported independent evidence, separate from new local six SDK cases.
Old exact event-notify-nandha/event-notify-pavi/event-reminder-live-due historical
FAIL rows are not rewritten; exact fresh-circle retest remains Mohan handoff.
Prior 18/20 visibility timing failure and upstream503 history remain historical.

## Environment, cleanup and external blockers

Node24.24.0/pnpm10.28.2;893 packages reused offline, zero downloads. All accounts,
coordinates, mailboxes, keys and data were synthetic. No Firebase secret files read,
production Arrival setting enabled, real message sent, APK built or service deployed.

Owned new RAM fixtures: PostgreSQL d01e73a1d1a4, loopback51709; Valkey d62575f59bac,
loopback51710. Owner label `circleup.owner=pavi-combined-250b2a1`; per-owner databases
and random schemas only. Cleanup verified full IDs/names/labels/no external or
persistent mounts and removed only these two fixtures. All **seven** containers
running before this session still running. No volume deletion. cleanup-results.json
records the result. Original feature worktrees remain unchanged.

**BLOCKED physical P1/P3/P4/P5/Arrival:** ADB zero devices; known APK dated27December.
Mohan must provide approved integrated APK/source SHA/hash, connected devices and
trusted gateway. FCM configuration/offline READY and DevOps setup confirmation are
retained; actual Firebase delivery **NOT TESTED**, awaiting explicit staging window,
permitted synthetic recipients and send authorization. HTTPS association **NOT
TESTED**, awaiting approved host/assetlinks matching installed signing certificate.
No certificates/permissions/device settings were changed. No user/teammate messages
sent. No corrective PR needed for erasure; new joint test/evidence are local and
uncommitted for review. Do not claim whole-project acceptance from these scoped runs.

## Next executable action

Preserve this worktree/test/evidence; review the joint regression addition. Execute
remaining UI/device acceptance only on approved integrated artifacts/environment;
N3 replacement needs owner delivery. Do not repeat completed cases. If another
release is selected, compare actual integrated diff and run only newly affected
regressions. No merge/deploy/real delivery without explicit authorization.
