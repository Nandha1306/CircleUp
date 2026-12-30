# Pavi combined-release acceptance - 30 December 2026

Tested release: **250b2a19d7ed25c8ecba78f99d29fd8744b7a95d**.
Worktree: `.worktrees/pavi-combined-acceptance-250b2a1`.
Branch: `test/pavi-combined-release-acceptance` (test/evidence only; no product changes).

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
`tests/call-push.test.ts`; committed in aaca358ad182634ed143c66c0d4909f75f1acd4b, not a new product feature.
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
| US008 export/delete | **PASS** service data isolation, deletion lifecycle/session/code coordination | Desktop download/schedule/sign-out/keep journey **PASS** below; physical phone **NOT TESTED** |
| US009 parent dashboard | **PASS** real parent-only children/circle API visibility and revocation | Full desktop Family dashboard **PASS** below; physical phone UI **NOT TESTED** |
| US010 circle approval | **PASS** parent-only account/circle approval and immediate withdrawal/session denial | Phone hand journey **NOT TESTED** |
| US012 guardian replacement | **BLOCKED** Nandha N3/Identity011 absent from tested release | Requires owner source/integration; unlink/relink is not replacement acceptance |
| US036/038 Calls | **PASS** selected API/DB lifecycle with fake LiveKit; P5 SDK/navigation evidence | Physical group target8/direct media **BLOCKED** on devices/build |
| US039 network recovery | **PASS** real browser Realtime expired-cursor recovery | Physical call Wi-Fi/audio continuity **BLOCKED**; different subsystem |
| US051 rules | **PASS** policy validation/history/restore/scope checks | Desktop rule history/restore **PASS** below; physical/device handoff remains |
| US052 toggles | **PASS** chat enforcement and component tab/active-call behavior | Final device toggle walkthrough **NOT TESTED** |
| US054 group management | **PASS** scoped admin management/restore, F4/F5 combined regressions | Desktop targeted moderation **PASS** below; physical/device handoff remains |

P3 parser/build-config and P4 fourteen existing checks retained, not unnecessarily
rerun: those source paths have no new combined conflict. Niviya P5 25/25 remains
reviewer-reported independent evidence, separate from new local six SDK cases.
Old exact event-notify-nandha/event-notify-pavi/event-reminder-live-due historical
FAIL rows are not rewritten; fresh-circle retests are recorded separately below.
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
sent. No corrective PR needed for erasure; the joint test/evidence are published for review in draft PR #178. Do not claim whole-project acceptance from these scoped runs.

## Next executable action

Preserve this worktree/test/evidence; review the joint regression addition. Execute
remaining physical/provider acceptance only on approved integrated artifacts/environment;
N3 replacement needs owner delivery. Do not repeat completed cases. If another
release is selected, compare actual integrated diff and run only newly affected
regressions. No merge/deploy/real delivery without explicit authorization.


## Historical Notifications and full browser follow-up

Draft PR: https://github.com/Nandha1306/CircleUp/pull/178. Initial test/evidence
commit: aaca358ad182634ed143c66c0d4909f75f1acd4b. Its completed hosted workflow
52695455083 passed all 17 checks, including gate. Earlier metadata failures were
fixed by using the required PR template and scoped title; earlier runs remain
historical. Follow-up documentation has its own head/CI status.

These are new real Chrome walkthroughs against the actual full local launcher
at release 250b2a19d7ed25c8ecba78f99d29fd8744b7a95d. They are separate from the
89 Vitest cases and three migration checks; those successful runs were not repeated.
Fresh Compose project circleup-pavi-final-20261230, port offset12000:
member17173/admin17174/dashboard17175, gateway30444, PostgreSQL47434, Valkey48380.
LOCAL_APP_READY was observed. External phone delivery was disabled; invitations
and OTP used only local synthetic mailboxes. No real Firebase/Brevo send.

| Follow-up scenario | Result | Actual evidence |
| --- | --- | --- |
| event-notify-nandha | PASS after selector repair | Real event detail UI announcement HTTP202; exactly two recipient inbox increments, sender0; recipient inbox UI rendered |
| event-notify-pavi | PASS after selector repair | Separate sender/context; real UI HTTP202, exactly two recipient increments, sender0; inbox UI rendered |
| event-reminder-live-due | PASS | Fresh circle start+65s, offset1minute; actual scheduler/outbox/consumer delivered exactly1 reminder to each of3 members; browser inbox rendered |
| event-seeded-announcement-regression | PASS | Same announcement submitted twice with same idempotency key; exactly two recipients, sender0, stable across worker cycles |
| event-seeded-reminder-regression | PASS | Seeded circle live due reminder exactly1/member; counts stable across repeated worker cycles |
| web-own-export-download | PASS | Actual Profile download produced parseable own-data JSON across service sections; synthetic own email verified; raw download excluded |
| admin-group-moderation-ui | PASS | Correct fresh-circle target; Cancel left active; confirmed disable persisted; restore returned the same circle to active |
| admin-rules-history-restore-ui | PASS after selector repair | Saved Groups rule, restored earlier version using history/confirmation, then restored original numeric policy |
| web-delete-schedule-and-keep-ui | PASS on resumed recovery | Cancel left account unchanged; local OTP scheduling returned200 and signed out; fresh login/Profile Keep returned204 and unscheduled controls |
| web-family-dashboard-circle-approval | PASS on resumed recovery | Full web UI account consent and circle approval; dashboard teen/circle visibility; Keep cancels removal, confirmed removal ends membership access404 |
| web-admin-feature-toggle-enforcement | PASS after readiness repair | Waited for loaded policy; Admin changed Chat true to false (HTTP200), member Chat tab disappeared; restored true (HTTP200), tab returned |

Machine history: .tmp/combined-acceptance/remaining-results.json. Earlier failed
selector/cooldown/baseline attempts are retained and are not first-attempt passes.
Events now uses role=tab; old role=button stopped before announcement submission.
Admin history needed its actual select; deletion recovery lives under Profile.
The first Family setup used adult-only IN signup rules and correctly received403;
the established synthetic QT teen policy was then seeded only in this new database.
A text-encoding locator failed after successful Family approval; recovery resumed
from the approved circle, without replaying consent/approval. The toggle harness
initially read its checkbox before policy loading; this is not a confirmed product
defect. No product fix was made. Sanitized screenshots and temporary scripts stay
under .tmp and are excluded from the PR.

N3 remains BLOCKED: latest fetched release17333c2240d1df540f3a8d16f5a73e1899f0ebe1
still has no Identity migration011; narrow guardian-title PR query found no delivery.
Its changes since the tested baseline are Niviya UI/test updates, not N3. No new
release-wide audit or baseline test rerun was performed.

### Follow-up closure and cleanup

All **11 distinct follow-up browser/integration scenarios have final PASS**.
Recovered attempts are explicitly separate from first-attempt results. The original
89 Vitest cases, three erasure regressions and three migration checks were not
rerun. No confirmed product defect or implementation change was necessary.

Owned runtime cleanup PASS: ownership/instance/exact IDs checked before shutdown;
stopped only four new containers (PostgreSQL, Valkey, LiveKit, gateway) and this
new launcher. All seven previously running containers remain running. Zero volume
operations; even the new synthetic database volume is retained. Evidence:
.tmp/combined-acceptance/final-runtime-cleanup.json. Original pending streams and
worktrees untouched. New runtime URLs above are historical and are now stopped.

Remaining gates: Nandha N3/Identity011 delivery; reviewer approval of draft178;
Mohan approved integrated APK/source/hash, trusted gateway and connected devices
for P1/P3/P4/P5/Arrival and phone story acceptance; DevOps explicit Firebase
window/synthetic-recipient send authorization; domain owner approved HTTPS host
and published assetlinks matching the installed APK signing certificate. No
physical media/ringing/public association/real delivery PASS is claimed. The
turning18 real notification/email observation remains NOT TESTED without the
appropriate provider authorization. No independent product development is pending.


## Durable authorization closure

[Role matrix and owner handoff](authorization-closure.md) and [sanitized historical/final execution ledger](authorization-closure-results.json) preserve the additional2 Arrival consumer and3 Parent-Teen route checks (5 finalPASS). Maintained tests are tests/arrival-consumer-authorization.test.mjs and tests/parent-child-route-authorization.test.mjs. Adapter simulation scope and original2 fixture failures are explicit. Existing89/11/migration/erasure checks were not repeated. Assigned tracker has a dated implementation/verification/blocked reconciliation. Published through existing PR178 only.
