# Closed-app Decline correction - 31 December 2026

Approved by Nandha as relayed explicitly by Pavi. Separate branchfix/pavi-closed-app-decline,base release406c2544134d19c453032029c1cc62e96f0b262b. Documentation PR231 remains separate. This is a focused bug fix before the31December noon freeze,no additional feature or permission.

## Before and after

Before: native Decline stopped the notice/vibration and stored an in-memory choice. With JavaScript closed,no authenticated listener ran,so no server rejection/caller update followed.

After: the notification Decline is an explicit Activity PendingIntent targeting the existing generic IncomingCallActivity. CallRing pins original expiry. A warm listener still receives the existing choice. A cold Decline silences immediately while retaining its deadline,uses the existing keyguard dismissal,and queues false before opening authenticated JS. Stale intents/unlock callbacks cannot affect a newer page/call. Cancelled/failed unlock does not open account UI. Back remains silence-only; Answer remains the existing unlock/join flow with an added current-expiry recheck.

PhoneRinging consumes a choice only for a unique current authenticated ringing call with matching private expiry metadata. It pins the login epoch and validates actor/session/token expiry after any async refresh; a per-action guard also checks ring expiry after refresh. No names,group IDs or credentials added to lockscreen/push/native storage. The notice still uses its existing expiry metadata,not a new public identifier. Ambiguous matches fail closed.

PendingDeclines quiets once and deduplicates by circle/call. Temporary network/server failures retry after1second only before the same ring deadline and within the same mounted login. Terminal authorization/membership/conflict refusals do not retry. Logout/session change/unmount stops subsequent sends. No new refresh credential is stored and no native HTTP/authentication path is introduced.

The unchanged authenticated Calls API records call_declines. Direct refusal ends the call with call.ended; group refusal publishes call.changed for the intended member while leaving other members eligible. Calls contracts,migrations,permissions and production configuration are unchanged.

## Actual verification

[Sanitized ledger](closed-app-decline-results-2026-12-31.json):**35 distinct finalPASS** with no claim of a single full-suite run.

| Scope | Actual result |
| --- | --- |
| Affected phone/component checks |14PASS:cold/warm choice,unique call matching,expiry,switched login,repeated taps,existing Answer/video/vibration behavior |
| Pending queue/authentication checks |14PASS:offline recovery,duplicate suppression,terminal refusals,expiry/unmount,in-flight logout,valid refreshed token,wrong actor/session/expired token,expiry during refresh |
| Native source-contract checks |5PASS across initial and targeted correction runs:direct Activity action,pinned expiry/keyguard/queue order,no stale callback effects,no new permissions/private lockscreen content |
| Actual PostgreSQL/Calls API,fake LiveKit |2PASS:authenticated direct caller state and one call.ended after simulated lost response/retry; group caller declinedCount and one call.changed,another member unaffected |
| Focused ESLint/root and mobile typecheck/diff |PASS |
| Corrected Kotlin/APK compilation,physical Android15/16 |NOT RUN/PENDING Mohan; source assertions do not establish native runtime acceptance |

Commands used:

```powershell
pnpm exec vitest run tests/phone-ringing.test.mjs tests/pending-call-decline.test.ts --maxWorkers=1
# After final refresh guard,only affected phone tests and new expiry test rerun; unchanged13 helper cases reused.
pnpm exec vitest run tests/closed-call-native.test.mjs --maxWorkers=1
# After stale-callback correction,only3 changed/new native-source cases rerun;2 unchanged prior passes reused.
pnpm exec vitest run tests/calls-db.test.ts -t 'delivers a restored phone decline|publishes one group decline' --maxWorkers=1
pnpm exec eslint apps/mobile/features/calls/PhoneRinging.tsx apps/mobile/features/calls/incoming-call.ts apps/mobile/features/calls/pending-decline.ts tests/phone-ringing.test.mjs tests/pending-call-decline.test.ts tests/closed-call-native.test.mjs tests/calls-db.test.ts
pnpm typecheck
```

Initial caller-test collection failed because this new checkout lacked a Calls workspace dependency link; linked existing cached dependencies and ran only the two unexecuted cases. First typecheck likewise lacked workspace plugin links; next revealed a possibly-undefined choice; explicit narrowing fixed it. Final root/mobile types pass. Original failed logs are retained under .tmp/decline-fix,not relabeled as passing attempts. No dependency downloads,full baseline acceptance runs or APK builds. Native contract results are recorded from worker tool transcripts; no nonexistent native JSON output is claimed.

## Ownership,local learning and cleanup

Changed implementation: apps/mobile/modules/incoming-call/android/src/main/java/circleup/incomingcall/{CallRing.kt,IncomingCallActivity.kt}; apps/mobile/features/calls/{incoming-call.ts,PhoneRinging.tsx,pending-decline.ts}. Tests extend existing phone/Calls suites and add only focused pending-action/native-contract files. Relevant local ignored learning/notifications/02-call-push.md incrementally explains before/after,actual blocks,token-refresh races,request/event flow and modification boundaries;not force-added or published. No private-key/email credential files read or copied. No Firebase send,permission toggle,service deployment or production flag change.

Owned RAM fixturecircleup-pavi-decline-fix,exactID52b2c32358bdee9d4f04717c6468a575dc8099c5e53136fb937e7e72ac822729,loopback51849,was removed after ID/name/label/tmpfs verification. All7 original running containers preserved;0volumeoperations. Existing databases/worktrees/failed evidence unchanged.

## Physical acceptance and remaining gates

Mohan must build/approve a corrected artifact with source commit+APK SHA256 and verify cold-JS locked/unlocked and warm Decline on Android15/16,notification and page actions,caller state and other-device silence,direct/group behavior,repeated taps,expired/newer call,logout/account switch,offline recovery,unlock cancel/error and overlay-denied/granted states. Privacy check:generic lockscreen only;no media start on Decline;no ordinary app UI before unlock. This report does NOT claim corrected physical acceptance.

Cold locked Decline requires unlocking to restore authenticated JS. If the user cancels unlocking,no server decline is promised;the phone is silenced. This is the approved bootstrap approach,not an unauthenticated background rejection. Metadata-only correlation intentionally refuses ambiguous same-expiry rings. In-memory retries do not promise survival across a subsequent OS process kill. Android force-stop is not ordinary cold JS startup. Any stronger no-unlock/durable background contract requires separate approval.

DevOps credential-exposure rotation/revocation and authorized real delivery window remain dependencies. No old exposed credential was used. PR231's reported physical passes remain historical evidence for earlier builds,not this corrected artifact. No merge or deployment authorized.
