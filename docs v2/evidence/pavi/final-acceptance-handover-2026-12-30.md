# Pavi final acceptance handover - 30 December 2026

## Lead action

Nandha: review [PR194](https://github.com/Nandha1306/CircleUp/pull/194). Test/evidence head44c7aad69eb67c4b36248a514001d4e963f2cd33 passed all17 checks in [run52714010990](https://github.com/Nandha1306/CircleUp/actions/runs/52714010990). Marked ready and review requested from Nandha1306 after CI passed; no review defect found. No merge performed. This documentation-only follow-up creates a later head whose CI must be checked separately before merging.

## Completed and verified scope

All seven Pavi implementation PRs171/167/170/164/165/166/172 and V3/N3 are merged. PR178 evidence is merged. N3 PR191 actualmerge3c3e4c01474571dde030aa330c73c4c5e671f2fa and PR178 actualmergeedbfdd90ee39428ce9ee258ecd22e1f9f1617747 were verified reachable in the preceding milestone; no repeated merge audit today.

Retained evidence:89 distinct combined cases on250b2a1;3 migration scenarios;3 erasure regressions (included in combined evidence, not an extra total);11 full-launcher/browser follow-up scenarios;5 synthetic Arrival/parent-route cases;14 focused N3 cases onedbfdd9. These are separate scopes, not an aggregate acceptance score. Historical failed attempts remain recorded. No successful tests rerun for this handover.

| Assigned area | Actual verification | Unverified / blocked |
| --- | --- | --- |
| P1/F6 incoming calls, invalid devices | Implementation merged; fake Firebase/worker/batch and privacy evidence retained | Locked-phone ringing,taps,permissions,real provider delivery BLOCKED |
| F4/F5/F7 and Groups | School ownership,confirmation/cancel/retry and bounded owner lookup tests PASS | Physical phone and real network performance remain unverified; historical18/20 invitation visibility failure remains historical |
| P2 reporting | Scoped/audited open-report access and removal tests PASS | Physical phone review journey NOT TESTED |
| P3/P4 invitations | HTTPS parser/config,SDK custom links and existing14 phone-invite checks retained | Approved host/certificate association; physical sharing/join; authorized real email BLOCKED |
| P5 and US036/038/039 Calls | API/fakeLiveKit,SDK actions and reviewer-reported25/25 evidence retained; browser Realtime recovery PASS | Real audio/video,8-person target,physical Wi-Fi/call recovery BLOCKED; browser Realtime recovery is not call-media recovery |
| APP-US024 Arrival | Consent,withdrawal/expiry,eligibility/privacy/deduplication and consumer retry evidence PASS within recorded local scope | Physical Android and deployed/provider acceptance BLOCKED |
| US001/002/003 registration/consent | Real browser/API synthetic account consent and activation PASS | Physical phone UX NOT TESTED |
| US007 turning18 | Boundary/repeat/guardian-access tests PASS | Actual provider notice/phone observation NOT TESTED |
| US008/009/010 export/delete/Family/approval | Real desktop download/deletion recovery and Family circle approval/removal PASS | Physical phone UX NOT TESTED |
| US012 guardian replacement | N3 merged;14 focused checks PASS incl real Identity/Notifications lock cleanup | Physical Android handover BLOCKED; no N3 implementation dependency remains |
| US051/052/054 Admin rules/toggles/groups | Actual browser policy history/restore,toggle restoration and correct-target moderation PASS | Device/deployed handoff remains; no whole-project acceptance claim |

See [combined ledger](pavi-combined-release-2026-12-30.md), [authorization matrix/results](authorization-closure.md) and [N3 report](n3-acceptance-2026-12-30.md). Previous separate-environment503 failures and failed performance/rehearsal rows are not overwritten by local functional passes.

## Exact external prerequisites

- Mohan: approved integrated APK path/sourceSHA/fileSHA256 and approval record; connected Android phones visible to ADB; trusted gateway URL and CA/trust setup. Then execute P1 ringing/taps/permissions,P3 HTTPS+custom links,P4 sharing/acceptance,P5 real media/network recovery,Arrival consent/stop/expiry/logout/membership-loss and physical N3/assigned phone journeys. Record device/OS/build/network and sanitized actual evidence. Target8 needs8 actual participants/devices.
- DevOps: explicit staging Firebase delivery window/timezone,permitted synthetic recipients and send authorization; current FCM API/IAM confirmation. Firebase configured/offlineREADY is already accepted evidence and was not repeated. Real invitation-email and turning18 provider observations also need explicit send approval.
- Domain owner with DevOps/Mohan: approved HTTPS host,public assetlinks.json binding com.anonymous.circleup to the actual installed APK signing SHA256,plus approved artifact using that host. Public association cannot be inferred from parser tests or forced device approval.

Prerequisite check this session: ADB enumeration succeeded with0devices; only known APK D:/cu-apk/apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk is dated27December (70095207bytes),not a newly approved integrated build. Known local handoff metadata and narrow GitHub check supplied no host/certificate/window approval. Connected-mail search for new CircleUp APK/Firebase/assetlinks/window/gateway handoffs since29December excluding GitHub notifications returned0messages; this does not assert that external channels were checked. No new credentials read,notification sent,device setting changed,APK built,environment restarted or production flag modified.

## Stop / resume

All currently executable assigned local verification is complete. PR194 awaits assigned review and latest-head mandatory CI; external owners must supply inputs above. Stop without polling. Resume only the newly enabled physical/provider acceptance or a confirmed review defect. Preserve prior results and failed attempts.

## Latest release delta verification - 30 December 2026

New verified delta head: **62cb668ff88b5c87077c2afcf5c4934745784fa4**, compared with **edbfdd90ee39428ce9ee258ecd22e1f9f1617747**. This extends the baseline evidence only for the affected paths below; it is not fresh full acceptance of every newly merged teammate feature.

Relevant changes: PR202 selects high-accuracy native positions only for consented Arrival sharing; PR199 adjusts the Android call-channel sound declaration; PR197 keeps invite previews beside the initiating control; PR196 adjusts report/delete control styling/accessibility. Nandha N2/Mohan chat photos add Groups018/019 and alter message/export/erasure paths. Phone keyboard/light-mode changes remain physical checks. No Identity,Notifications or Admin migration or private-RPC contract changed in this delta. New Groups migrations use the reserved unique018/019 numbers; message additions are optional fields. No incompatible contract or confirmed integration defect found in the inspected scope.

| New-change regression | Actual result |
| --- | --- |
| Invitation preview beside control and stale-link reset | 1PASS |
| Consented native Arrival high accuracy and background alert-state retention/withdrawal | 2PASS,synthetic SDK |
| Android call-channel construction | 1PASS,synthetic SDK; actual sound remains physical acceptance |
| Web/phone report control and retry-key behavior | 2PASS,component/SDK |
| Current Groups own-data export | 1PASS,actual PostgreSQL |
| Admin reported-message audit/privacy and idempotent removal | 2PASS,actual PostgreSQL/signed HTTP/mTLS |
| Chat member/privacy/policy/export/erasure and new read/typing data | 2PASS,actual PostgreSQL |
| School-owner and ordinary-member erasure on new schema | 2PASS,actual PostgreSQL |
| Web/phone chat visibility guards | 2PASS,component/SDK |
| Groups fresh1-19 and upgrade1-17 to18/19,each no-op replay | 2 migration scenarios PASS; unique reservation inventory and schema probes PASS |

**15 distinct targeted tests finalPASS**,plus2 migration scenarios. No unchanged89/11/5/14 baseline suite repeated. First attempt had2 SDK test failures and mobile/Groups collection errors from missing dependency links in the new checkout; reused existing workspace links and retried only failed/uncollected files. Passing invite/export/moderation cases not repeated. Initial migration script was blocked by the configured database-name guard; documented owner-name setting corrected only for the synthetic fixture. These first attempts remain in their logs and are not first-attempt passes. No product patch was made.

Evidence retained at sibling worktree .worktrees/pavi-release-delta-62cb668/.tmp/release-delta/ledger.json; per-run JSONs/ui.log/db.log/groups-retry.log/final.log/migration.log/migration-retry.log preserve results and failed-attempt history. Latest-release worktree has no tracked modifications. Reused dependencies; no runtime/tool download or APK build.

CleanupPASS: only new RAM PostgreSQL circleup-pavi-release-delta-62cb668,id a5eaf88a722c297d84ff4f9ad419c72c1682118f058de40ddd489f9e89e949b5,port51839,was removed after full owner/ID/name/tmpfs checks. All7 previously running containers preserved;0volumeoperations. No existing DB/stream mutations.

### Requirements and PR status reconciliation

Groups/membership and school ownership retain prior evidence,with delta erasure checks above. Organization circles PR148 merge567682e50ec5d6377656dd04c31fd8852f6968c4 is reachable; current delta makes no organization-authorization change. Phone push/invitation PR146 merge78f7f665d4ed83f74d7144651e8d01b54cf8e290 and invitation-email PR147 merge46a6f6c4d316e6b857fb804cf55a73d011d68ffc are reachable. Provider email/push and physical invitation acceptance remain unverified,not missing implementation. Existing Location map/consent/privacy and Arrival evidence remain scoped; high-accuracy SDK regression adds no new tracking or parental location authority. Parent-Teen/N3 evidence remains valid for unchanged Identity and relationship contracts. Incoming-call/report changes passed targeted checks above; P5 event-call actions are unchanged. No newly discovered approved requirement lacks implementation in the inspected delta. Physical/media/performance requirements remain unverified; historical18/20 and upstream503 failures retained.

PR194 status checked once: OPEN,head6fa0a05e12d3dc76d06c341352b59673fece74ad,ALL17CI PASS,no review feedback/comments,no merge. Nandha review was previously requested. This appended evidence is a documentation-only follow-up; its new head needs its own CI before any approved merge. Do not claim prior green covers a later commit.

External readiness checked once: ADB0devices; known APK still27December70095207bytes; no approved integrated APK/source/hash/gateway supplied. Narrow connected-mail handoff search returned0new matches; no new authorized Firebase window,recipient scope,HTTPS host/assetlinks/signing-certificate proof supplied in checked sources. Other channels not claimed checked. No delivery or public association attempted. Remaining exact owner prerequisites above are unchanged. All currently executable assigned delta checks complete; stop pending review/device/provider inputs.

## Physical evidence and call limitations reconciliation - 31 December 2026

Authoritative source: [release Checks](../../13-status-and-next-steps.md#checks), inspected at406c2544134d19c453032029c1cc62e96f0b262b, plus Mohan's artifact metadata relayed by Pavi. No successful test rerun or independent device acceptance was performed in this reconciliation.

Reported APK source reference:981455cbc733de014eb1a0921e8f555b027e23b6, verified ancestor of release. Reported SHA256:b0c92c1124f5029b4e8a62dee98202de0dd614f3a51a4be594dd8715f3ffab2f. Mohan reports a local merge with the same app code,F16 and Firebase Android configuration,local test server only. This is reported provenance,not a reproducible-build or independently hashed APK claim. Several scenarios used earlier builds: do not assign all passes to this hash,981455c or current406c254. Per-scenario build mapping remains outstanding.

| Scenario | Status and exact scope |
| --- | --- |
| Locked-screen incoming call,Android16,real Firebase | Mohan-reported PASS for ringing,screen activation,call page,sound,vibration and Answer; Decline PASS only in app-alive context,with closed-app defect below |
| Android15 locked-screen ringing | NOT TESTED; Android15 Wi-Fi participation in other scenarios does not establish this pass |
| Parent-Teen,Android16,synthetic accounts | Mohan-reported PASS for parent acceptance,guardian replacement and decline; does not establish every physical authorization/privacy/withdrawal variant |
| Invitation creation and pasted-link join | Mohan-reported PASS; does not prove public HTTPS association or native cold/warm deep-link variants |
| SMS/WhatsApp share actions | Mohan-reported PASS for opening share apps only; no actual message sent or recipient delivery verified |
| HTTPS Android App Links | BLOCKED on approved domain,public assetlinks association and installed signing-certificate match |
| Physical event-call actions | NOT TESTED; generic audio/video pass does not imply P5 event-start/navigation acceptance |
| Real email delivery | PENDING; no provider send acceptance inferred from invitation creation or app sharing |
| Existing audio/video,foreground calls,live location,Arrival reports | Prior Mohan-reported PASS retained; exact per-scenario build/network/device scope and privacy variants remain as originally evidenced |

### Overlay permission: platform constraint,not a blanket acceptance waiver

Approved P1 in [Pavi plan](../../remaining-work/pavi.md#p1-the-phone-rings-while-closed-or-locked-tonight-to-wednesday-noon) requires a loud notice on a locked/closed phone and tap-to-open; full-screen page was optional later scope. Android restricts background activity launches; user-granted SYSTEM_ALERT_WINDOW is one exception. Android14+ separately controls full-screen-intent permission. The two grants are not interchangeable. Sources: [Android background activity security](https://developer.android.com/guide/components/activities/secure-bal),[Android14 full-screen intents](https://developer.android.com/about/versions/14/behavior-changes-14#secure-fsi-notifications).

Actual implementation: CallRing.start posts a full-screen notification,then calls startActivity only when Settings.canDrawOverlays returns true. IncomingCallModule.coversApps/openCoverSettings expose the OS settings screen. Manifest declares USE_FULL_SCREEN_INTENT and SYSTEM_ALERT_WINDOW; user consent is still required. Therefore permission-dependent automatic page opening is a documented platform/device constraint of the enhancement,not a confirmed original-P1 defect by itself. No evidence establishes that the sponsor accepted it on every manufacturer/device. Notification/tap fallback with overlay denied and full-screen-intent grant states remains UNVERIFIED. Do not make overlay mandatory for ordinary notifications,auto-grant it,or claim overlay is Android's universal requirement for all incoming-call notices. No permission was changed.

### Closed-app Decline: confirmed functional gap,not an unavoidable platform limitation

Report expected: Decline rejects this member's call on the server so caller state updates. Actual: when app is fully closed,it only silences this phone. Reproduction is Mohan-reported; source corroborates the missing execution path:

- apps/mobile/modules/incoming-call/android/src/main/java/circleup/incomingcall/CallNoticeReceiver.kt:DECLINE invokes CallRing.choose(false).
- Same directory CallRing.kt:choose stores only in-memory CallChoice,stops notice/vibration and invokes optional onChoice. It neither launches the app nor sends/persists authenticated rejection. Answer alone uses IncomingCallActivity.join/openApp.
- IncomingCallModule.kt installs onChoice only while the Expo module exists. PhoneRinging.tsx is the JS consumer; after finding the matching authenticated current call,it invokes createCallApi(...).decline.
- services/calls/src/calls.ts:declineCall records call_declines; for a direct call it ends with reason declined; for a group it emits call.changed only for that member. No native/closed-JS path reaches it.

Android's user-action PendingIntent can invoke an app component even when its previous app process is absent; lack of a live JS listener does not by itself make server decline impossible. See [Android call notification actions](https://developer.android.com/develop/ui/compose/notifications/call-style). This is a confirmed correctness gap against Decline semantics,not an approved exception merely because release notes list it as a limit. User-swiped/destroyed process and OS force-stop are different states; the report does not prove force-stop delivery.

Smallest proposed correction,NOT IMPLEMENTED: route explicit native Decline into the existing authenticated app bootstrap/action-consumption path,retain the expiry-bound choice until the same current call and restored session are available,then reuse the existing decline API. Candidate changes are CallRing/CallNoticeReceiver/IncomingCallActivity and only any required incoming-call.ts/PhoneRinging handoff; keep Calls contracts unchanged. A lock-safe user-action activity path must not reveal ordinary account UI or open camera/microphone; preserve keyguard/unlock checks. Native code must not gain refresh credentials/private keys or trust raw FCM data as authorization. If the lead requires immediate remote rejection without unlocking/app bootstrap,that needs a separately approved authenticated background design; do not present the small bootstrap fix as meeting that stronger contract. Nandha/Calls contract approval and Mohan/native owner coordination are required before any implementation under the freeze.

Required new tests after approval: closed-JS notification/page Decline cold-start dispatch to correct call; existing warm path preserved; same-call/session/expiry binding; no action after logout/session switch/stale event; repeated taps idempotent; direct caller sees declined and other devices stop; group decline affects only intended member; offline/auth restore failure does not send unauthenticated/stale action; keyguard protects UI and media never starts; Android15/16 with overlay allowed/denied and full-screen permission states. These are proposed tests,not executed. Prefer targeted SDK/native tests plus physical cold-process evidence; do not rebuild/retest already-passing journeys without a changed-path reason.

### Security dependency: reported credential exposure

User reports Firebase credential exposure. Treat affected privileged credentials as compromised pending DevOps triage; scope/live validity not independently inspected. No private key,email credential,secret file or credential content was read/copied/printed/committed for this investigation. Public Android application configuration is not proof that an Admin SDK private key is safe.

DevOps must identify affected principals/key IDs privately,provision a least-privileged replacement through approved secret storage,update authorized consumers and revoke/disable exposed key material with a documented cutover. Review access/audit logs and any affected distributed secrets; address email credentials only if DevOps identifies them as exposed. Rotation/revocation completion is not confirmed. Do not reuse the exposed credential for more live acceptance,upload it as evidence,or consider deletion from a message sufficient revocation. Record sanitized rotation/revocation confirmation and approved testing window before further real Firebase acceptance. This is a security release dependency; no agent rotation/deployment/send was authorized or attempted.

### Remaining owner actions

- Nandha/Mohan: approve or explicitly disposition the closed-app Decline correctness gap and lock-safe smallest fix before code changes; accept/document optional overlay constraints and fallback scope.
- Mohan: provide per-scenario build/OS/mode evidence mapping; complete Android15 lock-screen,overlay-denied/full-screen fallback,physical event calls and missing native invitation variants. Existing Android16 successes stand; do not repeat them just to produce a report.
- DevOps/domain owner: confirm credential rotation/revocation and least-privileged distribution; approved Firebase window/recipients; HTTPS host/certificate/assetlinks matching installed signing SHA256; authorized real email delivery.
- Existing 8-person,4G/load and unmeasured privacy/network variants remain unverified. Localserver Android16 results do not imply staging/production acceptance. No new tracking or parental location authority authorized.

Documentation-only review on31December before the noon freeze. No product/permission/runtime change,test run,APK build,notification/email send,new PR or merge performed. Prior failed-attempt/performance/rehearsal evidence remains unchanged.

## Admin names acceptance evidence — 31 December 2026

**Evidence completed; ready for Nandha's acceptance sign-off; not formally accepted.**
This supersedes the missing Admin names evidence noted in the local checkpoint.
The shared [Thursday checklist](../../remaining-work/README.md#other-checks-on-thursday)
assigns "Names instead of IDs in the admin site" to Pavi, without a separate story
ID. Implementation was delivered in merged PR163 (`b33487b`); P2 PR170 retained
the existing name-lookup authorization contracts. No application code changed.

Latest fetched release: `232aaa5b25063411844a3bead1399bda7b50dc83`, unchanged from
the requested baseline. The runtime used existing clean worktree commit
`c0263ac99024b1dffffc376e980d182a78b409bf`; its `apps`, `services`, `packages` and
`scripts/local` trees match that release exactly. The documentation-only merge
difference does not alter these screens. This is local Chrome acceptance with
actual services and PostgreSQL, not staging, physical Android or provider acceptance.

### Existing evidence reused and limits

- The earlier `admin-group-restored.png` from the 30 December combined acceptance
  visibly shows the synthetic owner name. It has no organization fixture, so it
  cannot establish organization-name rendering. The older December27 Reports
  screenshot is unloaded and cannot establish target-name rendering; its Identity
  policy screenshot is not a Users-list check. These were inspected, not rerun.
- [P2 evidence](p2-message-reports-2026-12-29.md#actual-test-evidence) records the
  passing affected photo/report regressions including `report-names`. The existing
  `tests/report-names.test.ts` covers bounded user/group public-name lookups,
  malformed/oversized inputs and denial without the global reports grant, using
  mocked pools. No automated regression tests were repeated for this evidence PR.
- Earlier Admin policy/toggle/moderation browser passes remain intact. This
  walkthrough only fills the missing name-label screenshots and observations.

### Focused actual browser results

Synthetic seeded administrator: **Nandha · local admin**, signed in through local
email OTP and TOTP. The launcher supplies global grants for `identity`, `groups`,
`location`, `media`, `calls`, `expenses`, `events`, `users.read`, `users.moderate`,
`groups.read`, `groups.moderate`, `reports`, `places` and `organizations`.
No grants were broadened for this check, and no real account was used. Codes and
session tokens stayed in memory and are excluded from the evidence.

| Scenario | Expected | Actual | Result / sanitized screenshot |
| --- | --- | --- | --- |
| Users display names and action targets | Readable names for all three synthetic users; action targets use those names | Nandha · local admin, Pavi · local member and Mohan · local member appear; each has the corresponding named Suspend control; no moderation performed | PASS — [Users](admin-names-2026-12-31/users-names.png) |
| Groups owner and organization | CircleUp demo shows the owner's display name and assigned organization name | Nandha · local admin and Synthetic Names Academy rendered in the circle row | PASS — [Groups](admin-names-2026-12-31/groups-names.png) |
| Reports user and group targets | Readable target names; reporter identity remains confidential | Pavi · local member and CircleUp demo rendered; synthetic reporter Nandha's name absent from report rows | PASS — [Reports](admin-names-2026-12-31/reports-names.png) |

[Sanitized execution ledger](admin-names-2026-12-31/results.json) records expected
and actual results, commits, UTC timestamp, permissions, fixture boundary and
attempt history. Screenshots were visually inspected: only synthetic names,
synthetic UUIDs and test labels appear; no email addresses, credentials or OTPs.
The Users screen intentionally retains its explicit User ID column alongside
names. Diagnostic IDs and permission-sensitive/missing-name fallbacks are preserved;
this criterion does not grant access to otherwise restricted identities.

### Isolation, attempts and acceptance boundary

New Compose project `circleup-pavi-admin-names-20261231`, fresh database volume,
port offset22000: Admin27174, member27173, dashboard27175, PostgreSQL57434,
Valkey58380, gateway40444. Ports were checked free before startup, and the actual
launcher emitted `LOCAL_APP_READY`. No private environment file existed in this
worktree; no Firebase/email credential files were accessed. Mail used only the
local synthetic mailbox and no call/push/provider delivery was requested.

The organization was created and assigned through authenticated Admin/Groups APIs
in this new database. Two synthetic user/group report rows were seeded directly
in this new Admin database after exact Compose ownership verification. Report
submission was not retested or claimed; the Reports browser used the real report
list and Identity/Groups name-resolution APIs. Reduced-grant browser fallback was
not repeated: unchanged source and existing passing authorization evidence are reused.

Attempts1/2 were incomplete harness runs: the first used `cell` rather than the
actual `rowheader` role; the immediate login retry returned normal OTP429 during
cooldown. Attempt3, after correcting the temporary locator and waiting for the
cooldown, passed all three checks. These are final recovered results, not three
first-attempt passes or confirmed product defects. Prior failures remain recorded.
Temporary scripts/logs remain under the fix worktree's ignored `.tmp/admin-names`.

Cleanup checked exact project/directory ownership and stopped only this newly
created runtime. All **seven previously running containers** remained running;
zero volume operations, including retention of the new synthetic volume. An initial
PowerShell ownership check refused incorrectly decoded Unicode text without taking
action; explicit UTF-8 decoding then matched the exact directory and cleanup passed.
Existing worktrees and unrelated changes were preserved; no APK build, UI/source
change, real notification/email send, deployment or merge was performed.

**Nandha's action:** review the three screenshots, scope and fallback/privacy
interpretation, then explicitly record acceptance of this shared checklist item.
Passing local evidence and a review request do not themselves constitute that
sign-off. External physical/provider acceptance listed above remains separately pending.
