# N3 guardian replacement - focused independent acceptance

Tested integrated release: **edbfdd90ee39428ce9ee258ecd22e1f9f1617747**.
N3 PR191 merge: **3c3e4c01474571dde030aa330c73c4c5e671f2fa**.
PR178 merge: **edbfdd90ee39428ce9ee258ecd22e1f9f1617747**.
Both actual merge commits verified reachable from fetched origin/release.

**14 newly scoped checks PASS**,28 unrelated cases skipped. No previously successful broad suite was repeated. [Sanitized results](n3-acceptance-results-2026-12-30.json) preserve scenario names and unsuccessful setup history.

## Actual verification

| Scenario | Expected and actual | Result |
| --- | --- | --- |
| Atomic replacement and teen continuity | Old link stays active while pending; acceptance atomically marks old WITHDRAWN/new ACTIVE; existing teen access and rotated refresh continue; both consent records stored | PASS |
| Decline/cancel/expiry | Decline preserves old guardian; teen/current parent can cancel only authorized handover; expired/adult transitions refused | PASS |
| Repetition and concurrency | Repeated request returns same handover; only one pending per old link; concurrent accept records one grant/withdrawal | PASS |
| Capacity | Replacement consumes no extra parent slot; ordinary third parent remains denied | PASS |
| Initiator authorization | Teen,stranger,other linked parent cannot hand over someone else's link; own-email and existing-link conflicts refused | PASS |
| Verified acceptor and explicit consent | New verified-account session required; missing consent version400; oldparent,teen,stranger accepting replacement404; new guardian with consent204 | PASS |
| Post-swap relationship | Old guardian CheckGuardian-equivalent service query false and children empty; new guardian true only for linked teen; unrelated teen and stranger false; parents list excludes old guardian | PASS |
| Notifications integration | Real PostgreSQL and actual GuardianService.isGuardian feed actual Notifications lock functions: oldguardian lock read/write denied; stale old lock removed during live preference revalidation; new guardian may create own lock only for linked teen; outsider denied | PASS |
| Privacy | Old parent replacement request denied after swap; new-parent overview hides old-parent email; each adult's own export remains own profile and excludes teen ID/email | PASS |
| New browser/phone transport | Chrome handover screen pending/cancel behavior with fake API; web-cookie handover request binding; simulated mobile bearer request binding | PASS |

Execution commands:

```powershell
pnpm exec vitest run tests/identity-guardians-db.test.ts -t 'handing a link to another parent' --maxWorkers=1
pnpm exec vitest run tests/guardian-browser.test.ts tests/guardian-ui.test.ts tests/mobile-parent-linking.test.ts -t 'asks for the new parent|sends a handover for one link|sends a parent.*handover from the phone' --maxWorkers=1
pnpm exec eslint tests/identity-guardians-db.test.ts
pnpm exec tsc --noEmit
```

First command:11PASS/13skip (10 merged N3 cases plus one added independent integration case). Second:3PASS/15skip. Lint/typecheck/diff checks PASS. Browser enabled only for new handover case; no old browser consent cases repeated.

The first recovered attempt had zero executed tests because the reused dependency junction lacked @fastify/cookie. Offline install reused893 packages,downloaded0. Two subsequent setup attempts also executed zero cases because the disposable database name did not meet Identity's fixed-name guard. Created circleup_identity inside the same owned fixture; then all targeted checks passed. Original failed collection/setup logs are preserved locally, not relabeled passes.

## Scope and cleanup

No Nandha product source changed. Only existing guardian test file extended; test server now receives its existing pool dependency for the export assertion. Notifications migrations execute only in the explicit disposable Identity test database. The integration checker calls real Identity service/database logic directly; it does not claim a new gRPC/TLS or full deployed Groups authorization run. Existing workload and Groups role checks remain separate retained evidence.

Consent history is retained for accountability; an old GRANTED record is not live authority. Notifications cleanup is lazy on live relationship revalidation, not an immediate broadcast deletion. New guardian is not automatically added to any circle or granted another person's session/export. No child sharing consent was created or broadened by this test. Existing teen consent/cancel flow remains intact.

Owned RAM fixture circleup-pavi-n3-verification,exactIDcf34f75a8f5c28a552ba5644f7ed2d16c1951a029c80d435f6177f94bd43ade8,loopback51829 only. ExactID/name/ownerlabel/tmpfs verified before removal. All7 other running containers remained running;0volumeoperations. No real emails,FCM pushes,production flags,APK builds,deploys or merges. Synthetic accounts only. Raw logs and temporary keys remain excluded from publication.

## Remaining acceptance

N3 backend/runtime authorization gap is verified on the integrated release. Physical Android handover and other phone acceptance still require Mohan's approved APK/source/hash,connected devices and trusted gateway. Firebase delivery still requires explicit DevOps send window and permitted synthetic recipients; HTTPS verification requires approved host,assetlinks and installed signing-certificate proof. Real provider notices require send authorization. No new external inputs supplied during this verification. Stop after N3 evidence publication/review; do not repeat14checks to resume.
