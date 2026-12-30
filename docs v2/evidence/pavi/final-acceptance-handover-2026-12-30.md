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
