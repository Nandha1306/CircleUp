# Pavi: ringing, message reports, invite links

Read [the shared plan](README.md) first. Your past work here: Groups, Location, Android push and invitation links (#146), reported photos (#140), the ringing fix (#137).

**Start P1 tonight. It does not need Nandha's branch.** Rebase when N1 merges, because N1 also changes the Notifications Dockerfile.

## P1. The phone rings while closed or locked (tonight to Wednesday noon)

**Today:** [PhoneRinging.tsx](../../apps/mobile/features/calls/PhoneRinging.tsx) shows the call only while the app is open.

**Goal:** a call shows a loud notice on a closed or locked Android phone. Tapping it opens the app, and the existing ringing screen appears.

0. **Firebase, tonight.** Create a free project with the Android app name `com.anonymous.circleup`. Download `google-services.json` and a service account key. Keep both out of Git. Give Mohan the first file: his build reads it from `CIRCLEUP_FIREBASE_ANDROID_CONFIG` ([app.config.ts](../../apps/mobile/app.config.ts)). The worker reads the key from `FIREBASE_SERVICE_ACCOUNT_FILE`, with `PHONE_PUSH_ENABLED=1`.
1. **Worker.** Add a call worker in Notifications that reads `call.ringing` from the Calls stream. Copy the shape of [poll-inbox-worker.ts](../../services/notifications/src/poll-inbox-worker.ts) and [poll-inbox.ts](../../services/notifications/src/poll-inbox.ts).
2. **Who gets it.** Current members, except the caller, people who blocked the caller, and people who muted the circle or turned push off. In a one-to-one call, only the person being called.
   **Missing today:** `call.ringing` holds only the circle and call IDs. Add the caller, and the called person for one-to-one calls, as **optional** fields in [the event schema](../valkey-events.schema.json) and in [calls.ts](../../services/calls/src/calls.ts). Make this change yourself; Nandha reviews it. Never ring anyone when the caller is missing.
3. **Push.** Add a call message to [phone-push.ts](../../services/notifications/src/phone-push.ts): high priority, channel `circleup-calls`, and a lifetime no longer than the ringing time. As now, never put names or circle IDs in it.
4. **Phone.** In [PhoneNotifications.tsx](../../apps/mobile/features/notifications/PhoneNotifications.tsx), create the `circleup-calls` channel with the highest importance and a sound. A tap opens the app.
5. **Wiring.** Add the worker to the Notifications Dockerfile, [app.mts](../../scripts/local/app.mts) and [Staging](../12-staging.md).

Do the notice first. A full-screen call page over the lock screen may need another library: only try it if everything else is merged.

**Test:** the caller gets nothing, a blocked or muted person gets nothing, an old event does not ring, and the same event rings once.

**No Firebase yet?** Do not stop. `PhonePush` accepts a fake sender, so every rule above can be tested without it.

**Finished when:** a locked phone rings.

## P2. Chat: report a message (Wednesday afternoon to Thursday 12:00)

Steps 1 and 3 (Admin part) can start from `release` now. The rest needs only Nandha's pushed branch. Merge whenever you are ready.

**Today:** a member can report a person, a circle or a photo, but not one message.

**Goal:** a member reports a message. An admin reads it and removes it.

Follow the reported-photo flow you already know: [the media routes](../../services/media/src/routes.ts) and [photo-rpc.ts](../../services/admin/src/photo-rpc.ts).

1. Migration `004` in Admin: allow `message` as a report type. Add it to `targets` in [reports.ts](../../services/admin/src/reports.ts).
2. In a new Groups file, add two admin routes: read a reported message, and remove it with a reason. Both need the admin's reports permission.
3. An admin may read a message **only while a report about it is open**. Groups asks Admin first, as Media does for photos. Every look is saved in the audit log.
4. Removing sends `chat.changed`, so the message disappears from open screens. The admin page then closes the report with the existing decision route.
5. Add "Report" beside each message from someone else, on [web](../../apps/web/features/GroupChat.tsx) and [phone](../../apps/mobile/features/GroupChat.tsx). Reuse the sending code of [Report.tsx](../../packages/groups-ui/Report.tsx).
6. Show the message and a Remove button in the admin's [Reports.tsx](../../apps/admin/features/reports/Reports.tsx).

**Test:** no open report means no access, a normal admin without the permission is refused, removing twice is harmless, and the reporter's name is never shown.

## P3. `https` invite links (Thursday morning)

**Today:** only `circleup://` links open the app. See [invite-links.ts](../../apps/mobile/features/links/invite-links.ts).

1. Accept `https` links **only** from our own address, which comes from a setting.
2. Add the Android link filter in [app.config.ts](../../apps/mobile/app.config.ts).
3. The web address must serve `/.well-known/assetlinks.json` with the app's signing fingerprint. Read it from the build key with `keytool -list -v`. This file is only needed once we have a real address.

**Test:** our address works. Another host, a longer path or a strange token is refused.

**Test it now, without a public address.** Build with any test address, for example `circleup.example`, then approve it on an Android 12 or newer phone:

```sh
adb shell pm set-app-links --package com.anonymous.circleup 2 circleup.example
adb shell pm get-app-links com.anonymous.circleup
adb shell am start -a android.intent.action.VIEW -d "https://circleup.example/YOUR_INVITE_PATH"
```

The filter needs `autoVerify`, or the first command does nothing. Expect `approved` in the second. Details: [Android guide](https://developer.android.com/training/app-links/verify-applinks). When we get the real address, only the setting and the file change.

## P4. Invites by phone number: already works

No paid SMS is needed. When an owner enters a phone number, the app creates an invite link and opens the owner's own SMS or WhatsApp with the message ready: [invite-share.ts](../../packages/groups-ui/invite-share.ts). Mohan checks it by hand in US-014.

**Known limit:** anyone who receives that link can use it until it is used or expires after 24 hours.

## P5. Start a call from an event on the phone (Thursday morning)

**Today:** the web event page has "Start call". The phone does not.

1. The shared code exists: `startCall` in [useEvents.ts](../../packages/events-ui/useEvents.ts). See how [the web page](../../apps/web/features/GroupEvents.tsx) uses it.
2. Add audio and video buttons to the phone's [GroupEvents.tsx](../../apps/mobile/features/GroupEvents.tsx), with the same conditions as on web.
3. After starting, open the circle's Call tab and join that call.

**Test:** audio, video, a call that is already running, and calls turned off by an admin.

## Fixes found in the code scan (29 December)

Found by reading the code; nobody has reproduced them in the running app. Do **Must** items first.

- [ ] **F4. Must. A student can become owner of a school class.** When the teacher's account is deleted, the oldest member (often a child) is promoted, and the location rules then treat them as the teacher. An owner can also hand a class to a student. Refuse ownership transfer for school circles in [actions.ts](../../services/groups/src/actions.ts), and close the class instead of picking a new owner in [erasure.ts](../../services/groups/src/erasure.ts).
- [ ] **F5. Must. Remove, Transfer ownership and Leave act on one tap** (web and phone). Ask first, as Delete circle does: [Groups.tsx](../../packages/groups-ui/Groups.tsx).
- [ ] **F6. Must, with P1. One bad phone token stops notices for everyone.** A rejected token makes the whole batch retry. Skip that device; retry only when the push service itself fails: [phone-push.ts](../../services/notifications/src/phone-push.ts).
- [ ] **F7. If time. The map gets slow in a big circle.** Membership is checked one person at a time inside an open transaction. Check in batches: [routes.ts](../../services/location/src/routes.ts).

**Finished when:** each fix has a test or a written hand check.

## Hand tests (Thursday afternoon)

You test Identity, Calls and admin rules, on web and phone.

- [ ] US-001 Adult registration
- [ ] US-002 Teen registration (an admin must first lower the default age)
- [ ] US-003 Parent link and consent
- [ ] US-007 Turning 18 notice
- [ ] US-008 Download my data, delete my account
- [ ] US-009 Parent dashboard
- [ ] US-010 Parent approves a circle
- [x] US-012 Change parent links, including Nandha's new swap — Chrome and one phone
- [ ] US-036 Group call, with as many of us as possible (the target is 8 people)
- [ ] US-038 One-to-one call
- [ ] US-039 Turn Wi-Fi off and on during a call
- [ ] US-051 Change rules in the admin site
- [ ] US-052 Turn a feature off and on
- [ ] US-054 Manage groups
- [ ] An invitation email reaches a real address (with Nandha)


## Evidence closure - 30 December 2026

This dated status supersedes the original planning checklist above without relabeling historical hand tests. All eight assigned implementation items P1/F6,F4,P2,F5,P3,P5,P4,F7 are implemented; the seven implementation PRs171/167/170/164/165/166/172 and V3 168 are merged. Tested product baseline250b2a1.

| Area | Implementation/publication | Verified | Remaining |
| --- | --- | --- | --- |
| P1/F6,F4,P2,F5,P3,P5,F7 | Merged in assigned PRs | Existing89 focused combined cases,3 migration scenarios,3 erasure cases; SDK/component evidence labeled | P1/P3/P5 physical APK/device/provider acceptance BLOCKED |
| P4 | Existing implementation retained | Existing14 checks reused | Mohan physical sharing/acceptance BLOCKED |
| APP-US-024 | Location/Identity/Groups/Notifications integration implemented on tested release | Existing actual-service evidence plus2 new synthetic consumer retry/withdrawal checks PASS | Physical/deployed acceptance BLOCKED; no production delivery authorization |
| Parent-Teen authorization | Existing consent/dashboard/circle approval and V3 merged | Existing browser/API evidence plus3 new route-denial checks PASS | Atomic replacement US012/N3 BLOCKED on Nandha; phone UX remains unverified |
| Assigned web hand tests | Registration/consent,export/delete,Family/circle approval,Admin rules/toggles/group moderation verified within recorded scope |11 follow-up scenarios finalPASS; historical recovered failures retained separately | Turning18 actual provider notice,physical Calls/audio/network,target8 NOT TESTED/BLOCKED |
| Evidence PR178 | Published draft; no product code changes | Head545b57d had17/17 CI PASS,no review decision at last single check | Updated evidence head needs mandatory CI and reviewer approval; no merge performed |

Durable [authorization matrix/results](../evidence/pavi/authorization-closure.md), [sanitized execution ledger](../evidence/pavi/authorization-closure-results.json), and [combined acceptance](../evidence/pavi/pavi-combined-release-2026-12-30.md). Five new adapter checks do not claim JWT/mTLS/physical/provider end-to-end acceptance. Nandha,Mohan,DevOps prerequisites are listed in the handoff. No new Parent-Teen scope authorized.

## N3 acceptance update - 30 December 2026

Supersedes earlier N3-blocked rows: Nandha PR191 merged as3c3e4c01474571dde030aa330c73c4c5e671f2fa; evidence PR178 merged asedbfdd90ee39428ce9ee258ecd22e1f9f1617747. Actual merges reachable from fetched release. Independent focused N3 acceptance:14PASS (11 actual PostgreSQL/Identity cases incl Notifications lock cleanup/privacy +3 new browser/transport cases),28 unrelated skipped. No product implementation change. US012 backend/relationship/consent verified; physical phone handover remains BLOCKED on approved APK/devices/gateway. Earlier collection/setup failures retained; no preexisting successful suites repeated. [Report](../evidence/pavi/n3-acceptance-2026-12-30.md) and [sanitized ledger](../evidence/pavi/n3-acceptance-results-2026-12-30.json). Other physical/provider prerequisites remain as recorded.

## Final handover reconciliation - 30 December 2026

Latest authoritative status: all assigned implementations merged; PR178 merged; N3 backend/runtime verified14PASS. PR194 test/evidence head44c7aad passed17/17 hosted checks (run52714010990),marked ready and assigned review explicitly requested from Nandha1306. No review decision or merge yet. Documentation-only handover follow-up requires its own head CI; previous green is not automatically transferred.

Completed local acceptance is scoped in the [final handover](../evidence/pavi/final-acceptance-handover-2026-12-30.md). Physical phone acceptance,real provider notice/delivery,HTTPS public association and unmeasured real media/network/performance requirements remain NOT TESTED/BLOCKED,not Done. ADB0devices; known APK27December; no approved integrated artifact/source/hash/trusted gateway or explicit DevOps send window/recipients/domain association supplied in checked sources. N3 is no longer an external implementation blocker. Historical failures are preserved. No tests repeated in this closure. Next: Nandha review194; Mohan build/devices/trust; DevOps authorized delivery window and domain/signing association. No further independent implementation assigned.

## Physical acceptance reconciliation - 31 December 2026

Supersedes earlier blanket phone-pending entries only within exact reported scope. Mohan's release [Checks](../13-status-and-next-steps.md#checks) and Pavi-relayed artifact metadata: APK source981455c (reported local merge,same app code),SHA256b0c92c1124f5029b4e8a62dee98202de0dd614f3a51a4be594dd8715f3ffab2f,F16/Firebase configured,localserver only. Several checks used older builds; do not attribute every pass to this APK/hash/currentrelease.

| Item | Current acceptance | Remaining |
| --- | --- | --- |
| P1 locked-screen call,Android16 | Mohan-reported PASS:real Firebase,wake,page,sound,vibration,Answer; Decline works when app alive | Android15 NOT TESTED;closed-app remote Decline FAIL;overlay-denied/full-screen fallback UNVERIFIED |
| US003/US012 Parent-Teen,Android16 | Mohan-reported PASS:accept,guardian replacement,decline with synthetic accounts; prior14localchecks retained | No blanket physical privacy/withdrawal pass;per-scenario build mapping needed |
| Invitations/P4 | Mohan-reported PASS:create,paste-link join,SMS/WhatsApp app opening | No actual SMS/WhatsApp sent;HTTPS association BLOCKED;do not infer native custom-scheme variants |
| P5 physical event calls | NOT TESTED | Mohan event-start/navigation,existingcall/disabled-call device evidence |
| Location/Arrival and audio/video | Earlier Mohan-reported PASS retained in documented localserver scope | Remaining physical privacy/network/performance variants not inferred |
| Real email | PENDING | Authorized provider test and recipient evidence |
| Firebase credential incident | SECURITY DEPENDENCY:reported exposure;rotation/revocation unconfirmed | DevOps private triage,replacement,consumer cutover,revocation,audit confirmation before more live tests |

Closed-app Decline is a source-corroborated implementation gap: native choice only silences/stores in memory,while server rejection requires mounted authenticated JS. Smallest proposed authenticated cold-bootstrap handoff and required tests are in the [existing handover](../evidence/pavi/final-acceptance-handover-2026-12-30.md#closed-app-decline-confirmed-functional-gapnot-an-unavoidable-platform-limitation); NOT IMPLEMENTED,needs Nandha/Mohan approval. Overlay launch dependence is a documented Android/platform constraint of optional full-page behavior,not a blanket accepted exception or permission change. No new parental location access/tracking,tests,builds,credential reads or runtime changes in this reconciliation.

## Admin names evidence closure — 31 December 2026

The shared Thursday check "Names instead of IDs in the admin site" has no separate
task ID and is assigned to Pavi. Implementation PR163 is merged. **Three focused
local Chrome checks PASS:** Users display/action names, Groups owner/organization
names and Reports user/group target names with reporter confidentiality preserved.
Release `232aaa5b25063411844a3bead1399bda7b50dc83`; the isolated runtime's existing
`c0263ac` worktree has identical application/service/local-launcher source.

[Expected/actual results, administrator permissions, sanitized screenshots and attempt history](../evidence/pavi/final-acceptance-handover-2026-12-30.md#admin-names-acceptance-evidence--31-december-2026).
Existing lookup-denial regression evidence was reused, not rerun. Intentional
User ID details and permission-sensitive fallbacks remain unchanged. No product
defect found or application code changed. Only the newly created synthetic runtime
was stopped; all seven existing containers and all volumes were preserved.

Evidence PR234 is now **merged** as
`8894536cca1e7fd305834f1adf586a68608e5d77`, reachable from the verified release on
1 January 2027. Its final head `b5e9bc1` passed 17/17 hosted CI checks. No explicit
acceptance sign-off is recorded in the checked PR reviews/comments.

**Evidence complete and published; formal acceptance by Nandha PENDING.**
Do not treat the review request or local PASS results as Nandha's acceptance.
Physical/provider dependencies retain their separately recorded statuses. The
earlier closed-app Decline proposal above is historical: fix PR232 is now merged;
Mohan owns its corrected-APK physical verification.
