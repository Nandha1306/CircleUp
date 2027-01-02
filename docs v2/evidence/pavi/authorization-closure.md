# Arrival and Parent-Teen authorization closure

Reviewed checkout: 545b57db33170f5400550c176965b41f9b85d791 (product baseline250b2a19d7ed25c8ecba78f99d29fd8744b7a95d).
Fetched release:17333c2240d1df540f3a8d16f5a73e1899f0ebe1. Later diff is UI/tests; no N3 migration011.

## APP-US-024

Available local approval/contract evidence: historical Location13 arrival guide (pavi-decisions-acceptance worktree), docs v2/02-use-cases.md UC03, docs v2/07-story-evidence.md US024, shared event schema and private RPC contracts. No new sponsor requirements supplied. Historical guide's pending Identity/Notifications statements are superseded by actual merged integration evidence.

Implemented: separately consented valid saved-pin snapshot; nonfuture GPS fix<=60seconds, accuracy<=50m, distance+accuracy<=100m; transactional one-shot metadata-only event. Event subject must equal alertId. Live Location consent/share/expiry/policy checks, Groups eligibility and Identity active-account checks gate insert. Sender exclusion, muted/blocked/suspended/removed recipient suppression, event/recipient dedupe and fail-closed dependencies are covered by retained CI/readiness and89-test evidence. Consent withdrawal suppresses future delivery; it does not retroactively erase a notice delivered while consent was valid.

New missing boundary checks: actual ArrivalConsumer tick/recover/ack logic with real fanout/insert SQL call path, but simulated stream, database and live-check adapters. Two finalPASS: partial insert is not acknowledged, retry deduplicates existing recipient and persists remainder before ACK; withdrawal before retry acknowledges suppression without delivering the remaining recipient. No real Valkey/database/Identity/Firebase claims from these two tests. Existing real-service evidence reused, not repeated.

No confirmed missing approved Arrival product functionality found. Physical Android arrival/privacy and deployed/provider verification remain BLOCKED. No production delivery enabled.

## Role matrix

| Actor | Allowed | Denied / limits | Source / retained evidence |
| --- | --- | --- | --- |
| Waiting teen | Own pending parent request/cancel; limited waiting session | Groups/location/media and self-approval denied | Identity guardians service; identity-guardians-db; guardian-browser; mobile-parent-linking |
| Active teen | Ordinary member rights; own share consent/withdrawal; own export/delete | Circle join awaits linked-parent approval; cannot approve own request or grant guardian rights | Groups approvals; A05 integrated parent/circle case; export/deletion evidence |
| Current linked parent of minor | Own incoming request consent; own linked-teen dashboard/circle metadata; approve join; remove non-owner teen with confirmation; grant/revoke class consent | No automatic circle membership, peer roster identity/location access, child session or child data-export authority; cannot remove circle-owning teen | Groups children.ts childRoutes/approvals.ts approvalRoutes; Identity GuardianService; real Family browser follow-up |
| Pending, withdrawn or unrelated parent/member | Own ordinary member rights only | No child dashboard data or child removal/class-consent mutation for an unrelated child | Identity children/isGuardian; new parent-route gap checks; existing withdrawal/turning18 evidence |
| Adult former child (18+) | Own independent member account | Former link no longer grants parent child-dashboard/control/lock authority | Identity GuardianService.children/parents/isGuardian; turning18 + notification lock evidence |
| Circle owner | Scoped membership management under existing rules | Cannot substitute owner status for parental consent/approval | Groups approvals; A05 owner/teen denial and F4/F5 evidence |
| Teacher | Existing assigned-class access under approved teacher role and separate parent location consent | No general Family rights or unrestricted tracking; no new Teacher functionality authorized here | Groups/location classes.ts; existing arrival-live class-privacy evidence |
| Administrator | Existing scoped policies/moderation and audited open-report access | No guardian privilege merely from admin role; child routes require live Identity child relationship | Scoped admin evidence; new child-route denial actor model |
| Approved workloads | Only explicitly authorized mTLS methods and minimal relationship/member/status fields | Unapproved workload/method denied; outage must not grant access | Eligibility/Arrival RPC allowlists; retained RPC/readiness CI |

V3 parent locks are implemented/merged: current parent may manage their own lock for a linked minor; cannot clear another parent's live lock; muted-circle preference remains independent. Existing ten lock checks are reused, not rerun. Atomic guardian replacement remains Nandha N3, not a lock-cleanup or unlink/relink substitute.

## New execution evidence

[Sanitized execution history](authorization-closure-results.json):3PASS parent-route tests,2FAIL invalid synthetic Arrival fixture.
Sanitized retry history:2PASS after subject=alertId fixture correction; passing parent tests not repeated.
Final5 distinct new checks PASS. Parent checks cover12 denied mutations (4 actor models x DELETE membership / PUT class consent / DELETE class consent), Identity-outage reads/removals fail closed before database access, and supplied childId/guardianId query parameters cannot select another child.

These are route/business-rule tests with injected caller/relationship adapters, NOT fresh JWT/mTLS/database end-to-end tests. Existing CI and integrated89 evidence cover the real authentication/dependency boundaries. No environment/container/database changes, product changes or new PR required. Durable tests: tests/arrival-consumer-authorization.test.mjs and tests/parent-child-route-authorization.test.mjs. Promoted from the executed temporary TypeScript checks using TypeScript syntax erasure and relative import adjustment; runtime assertions unchanged. No successful tests rerun during evidence closure. Focused lint verifies the promoted files. Original temporary source/results remain preserved locally.

## Status and next action

PR178 OPEN DRAFT, head545b57d ALL17 hosted checksPASS, no review decision. N3 still absent, no open guardian-title PR. One status check only.
Remaining: Nandha N3 source/Identity011 + scope/review; reviewer approval178; Mohan approved APK/source/hash, phones and trusted gateway; DevOps explicit Firebase send window/recipient authorization; HTTPS domain owner published assetlinks/signing certificate proof. Turning18 real provider notice and physical phone acceptance remain untested/blocked as recorded. No further independently executable listed verification remains.

## Remaining acceptance handoff

- Nandha: review PR178; deliver approved atomic N3 replacement with Identity011, web/mobile controls and accept/decline/repeat/unauthorized/continuous-session evidence. Existing guardian links must remain active until replacement acceptance. No agent merge authorization.
- Mohan: approved integrated APK, exact source commit and file hash; connected devices and trusted gateway. Then P1 locked-phone ringing/taps/permissions, P3 HTTPS/custom-scheme links, P4 phone invitation sharing/acceptance, P5 real audio/video and network recovery, Arrival stop/expiry/logout/membership-loss privacy. Record actual device/OS/network/time and results; physical target8 remains unverified.
- DevOps/domain owner: explicit staging Firebase send window and permitted synthetic recipients; FCM/IAM readiness confirmation; approved HTTPS host and published assetlinks.json matching installed APK signing SHA256. Real invitation-email and turning18 provider notice require explicit send authorization. No real send/deploy enabled by this evidence PR.
