# Story evidence

For team members and demo reviewers: where each of the 58 stories lives, what tests it, and whether a person has tried it. Story numbers come from the original project plan. Checked against the code on 27 December 2026; chat added on 29 December. The detailed test records were removed from this folder and remain in Git history at `b9e206e`.

Current remaining-work implementation record: [V3 parent notification lock](evidence/niviya/v3-parent-notification-lock.md). This records local automated verification; independent hand review, deployment and merge are still pending.

Focused reconciliation on 1 January 2027 at release `8894536`: the US-048,
US-049 and US-055 notes below include merged PR235, and
[Admin names evidence](evidence/pavi/final-acceptance-handover-2026-12-30.md#admin-names-acceptance-evidence--31-december-2026)
is published through merged PR234. Historical hand-test cells/counts are retained;
this is not a new full acceptance audit. See the
[release reconciliation](13-status-and-next-steps.md#checks) for CI provenance,
author-reported tests and remaining physical/sign-off limits.
## How to read it

| Column | Meaning |
| --- | --- |
| Code | Main files, not every file. A file being listed does not prove the story is complete |
| Automated test | Test files that touch the story. **This document did not run them.** "(opt-in)": some or all cases need a database, broker or browser and are skipped without it; [CI](../.github/workflows/ci.yml) sets up many of these |
| Scripted run | Row IDs from the 26 December scripted browser run (automation with test accounts, not a person, older release). All passed unless marked. "-" means no row mapped |
| Hand test | "not run" unless an evidence file records a person doing it |


## Remaining-work evidence

| Task | Evidence | Verification |
| --- | --- | --- |
| F16 — Phone notification setup visibility | [Implementation and limits](evidence/niviya/f16-phone-notification-settings.md) | Component tests, focused ESLint and typecheck are recorded in the task evidence. |
| V4 — Web/admin design and accessibility | [Implementation, coverage and synthetic browser screenshots](evidence/niviya/v4-design-accessibility.md) | Browser fixture and focused check details are recorded in the evidence file. |

## Onboarding and identity

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-001 Adult registration | [identity/service.ts](../services/identity/src/registration/service.ts), [SignIn.tsx](../packages/member-ui/SignIn.tsx), [LoginShell.tsx](../apps/mobile/features/auth/LoginShell.tsx) | [identity-registration-db](../tests/identity-registration-db.test.ts) (opt-in), [identity-registration-age](../tests/identity-registration-age.test.ts), [identity-otp](../tests/identity-otp.test.ts), [mobile-onboarding](../tests/mobile-onboarding.test.ts) | - | not run | - |
| US-002 Teen registration | [identity/registration-age-policy.ts](../services/identity/src/registration-age-policy.ts), [identity/service.ts](../services/identity/src/guardians/service.ts) | [identity-guardians-db](../tests/identity-guardians-db.test.ts) (opt-in), [a05-complete](../tests/a05-complete.test.ts) (opt-in), [guardian-browser](../tests/guardian-browser.test.ts) (opt-in) | - | not run | Default ages block teens until an admin lowers them ([rules](08-rules.md)) |
| US-003 Parent link and consent | [identity/routes.ts](../services/identity/src/guardians/routes.ts), [guardians.tsx](../packages/member-ui/guardians.tsx), [parent-links.ts](../apps/mobile/features/auth/parent-links.ts) | [identity-guardians-db](../tests/identity-guardians-db.test.ts) (opt-in), [guardian-ui](../tests/guardian-ui.test.ts), [mobile-parent-linking](../tests/mobile-parent-linking.test.ts) | - | not run | - |
| US-004 Student activation | [groups/classes.ts](../services/groups/src/classes.ts), [groups/roster.repository.ts](../services/groups/src/repositories/roster.repository.ts), [Classes.tsx](../packages/groups-ui/Classes.tsx) | [group-roster](../tests/group-roster.test.ts), [group-roster-db](../tests/group-roster-db.test.ts) (opt-in), [teacher-classes-db](../tests/teacher-classes-db.test.ts) (opt-in) | - | not run | A student activates by accepting the roster invitation |
| US-005 Teacher onboarding | [identity/teachers.ts](../services/identity/src/teachers.ts), [Teachers.tsx](../apps/admin/features/teachers/Teachers.tsx) | [identity-teachers-db](../tests/identity-teachers-db.test.ts) (opt-in), [identity-teachers-http](../tests/identity-teachers-http.test.ts) | - | not run | Admin grants the teacher flag |
| US-006 Same account on web and mobile | [identity/service.ts](../services/identity/src/sessions/service.ts), [session.ts](../packages/member-ui/session.ts), [api.ts](../apps/mobile/features/auth/api.ts) | [identity-sessions-db](../tests/identity-sessions-db.test.ts) (opt-in), [member-session](../tests/member-session.test.ts), [mobile-auth](../tests/mobile-auth.test.ts) | AUTH-1 to 6 (web) | pass: phone sign-in only, 27 Dec | - |
| US-007 Turning 18 | [identity/rules.ts](../services/identity/src/guardians/rules.ts), [identity/turning-18.ts](../services/identity/src/guardians/turning-18.ts), [notifications/adult-notice.ts](../services/notifications/src/adult-notice.ts) | [identity-guardians-db](../tests/identity-guardians-db.test.ts) (opt-in), [turning-18-db](../tests/turning-18-db.test.ts) (opt-in), [adult-notice-db](../tests/adult-notice-db.test.ts) (opt-in) | - | not run | Adult rules are worked out from date of birth. The "you are now 18" inbox notice is merged; its screens are not checked by hand |
| US-008 Delete account and export data | [identity/deletions.ts](../services/identity/src/deletions.ts), [identity/export.ts](../services/identity/src/export.ts), [deletion.ts](../packages/member-ui/deletion.ts), [export.ts](../packages/member-ui/export.ts) | [account-deletion-db](../tests/account-deletion-db.test.ts) (opt-in), [account-erasure](../tests/account-erasure.test.ts), [member-export](../tests/member-export.test.ts), [member-export-db](../tests/member-export-db.test.ts) (opt-in) | - | not run | - |

## Guardianship

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-009 Parent dashboard | [groups/children.ts](../services/groups/src/children.ts), [Family.tsx](../packages/groups-ui/Family.tsx) | [a05-complete](../tests/a05-complete.test.ts) (opt-in) | - | not run | - |
| US-010 Approve a group join | [groups/approvals.ts](../services/groups/src/approvals.ts), [JoinApprovals.tsx](../packages/groups-ui/JoinApprovals.tsx) | [a05-complete](../tests/a05-complete.test.ts) (opt-in) | - | not run | - |
| US-011 Teacher dashboard | [groups/classes.ts](../services/groups/src/classes.ts), [Classes.tsx](../packages/groups-ui/Classes.tsx) | [teacher-classes-db](../tests/teacher-classes-db.test.ts) (opt-in), [classes-ui](../tests/classes-ui.test.ts) | - | not run | - |
| US-012 Changes to guardian links | [identity/service.ts](../services/identity/src/guardians/service.ts) | [identity-guardians-db](../tests/identity-guardians-db.test.ts) (opt-in) | - | not run | - |

## Groups

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-013 Create a group | [groups/group.repository.ts](../services/groups/src/repositories/group.repository.ts), [Groups.tsx](../packages/groups-ui/Groups.tsx) | [groups](../tests/groups.test.ts), [groups-web](../tests/groups-web.test.ts) (opt-in) | GRP-2 | not run | - |
| US-014 Invite members | [groups/routes.ts](../services/groups/src/routes.ts), [invite-share.ts](../packages/groups-ui/invite-share.ts) | [invite-link](../tests/invite-link.test.ts), [invite-share](../tests/invite-share.test.ts), [a05-complete](../tests/a05-complete.test.ts) (opt-in) | GRP-3 | not run | Phone and link invites are shared by the member |
| US-015 Accept or decline an invite | [groups/routes.ts](../services/groups/src/routes.ts), [Groups.tsx](../packages/groups-ui/Groups.tsx) | [a05-complete](../tests/a05-complete.test.ts) (opt-in), [groups-web](../tests/groups-web.test.ts) (opt-in) | GRP-3 to 5 | not run | - |
| US-016 Remove a member | [groups/actions.ts](../services/groups/src/actions.ts) | [a06-revocation](../tests/a06-revocation.test.ts), [groups-web](../tests/groups-web.test.ts) (opt-in) | GRP-6, 8 | not run | - |
| US-017 Transfer ownership | [groups/actions.ts](../services/groups/src/actions.ts) | [groups-web](../tests/groups-web.test.ts) (opt-in) | - | not run | - |
| US-018 Leave a group | [groups/actions.ts](../services/groups/src/actions.ts) | [groups-web](../tests/groups-web.test.ts) (opt-in) | GRP-7 | not run | - |
| US-019 School group from roster | [groups/classes.ts](../services/groups/src/classes.ts) | [group-roster-db](../tests/group-roster-db.test.ts) (opt-in), [teacher-classes-db](../tests/teacher-classes-db.test.ts) (opt-in) | - | not run | - |

## Location

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-020 Share live location | [location/routes.ts](../services/location/src/routes.ts), [LiveLocation.tsx](../packages/location-ui/LiveLocation.tsx), [controller.ts](../apps/mobile/features/location/controller.ts) | [location](../tests/location.test.ts) (opt-in), [location-client](../tests/location-client.test.ts), [mobile-location](../tests/mobile-location.test.ts) | LOC-2, 3, 9, 14 | not run | Native GPS not tested |
| US-021 Share a one-time pin | [location/routes.ts](../services/location/src/routes.ts), [client.ts](../packages/location-ui/client.ts) | [location](../tests/location.test.ts) (opt-in) | - | not run | - |
| US-022 See members on a map | [location/routes.ts](../services/location/src/routes.ts), [Location.tsx](../packages/location-ui/Location.tsx) | [geographic-map](../tests/geographic-map.test.ts), [location-map](../tests/location-map.test.ts), [real-map-browser](../tests/real-map-browser.test.ts) (opt-in) | LOC-1, 4, 5 | not run | - |
| US-023 Teacher tracks students | [location/classes.ts](../services/location/src/classes.ts), [groups/classes.ts](../services/groups/src/classes.ts) | [teacher-classes-db](../tests/teacher-classes-db.test.ts) (opt-in), [arrival-live](../tests/arrival-live.test.ts) (opt-in) | - | not run | The 26 Dec run predates this feature |
| US-024 Arrival notification | [location/arrival-alert.ts](../services/location/src/arrival-alert.ts), [notifications/arrival-consumer.ts](../services/notifications/src/arrival-consumer.ts), [notifications/arrival-worker.ts](../services/notifications/src/arrival-worker.ts) | [location-arrival](../tests/location-arrival.test.ts), [arrival-live](../tests/arrival-live.test.ts) (opt-in), [notifications-arrival](../tests/notifications-arrival.test.ts) | LOC-8 (consent only) | not run | Delivery is wired in the local launcher; deployed delivery not verified |

## Photos

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-025 Upload photos | [media/uploads.ts](../services/media/src/uploads.ts), [media/image-worker.ts](../services/media/src/image-worker.ts), [Album.tsx](../apps/web/features/Album.tsx), [AlbumScreen.tsx](../apps/mobile/features/photos/AlbumScreen.tsx) | [media-upload](../tests/media-upload.test.ts), [media-upload-db](../tests/media-upload-db.test.ts) (opt-in), [media-worker](../tests/media-worker.test.ts) | photo-upload-ready | not run | - |
| US-026 Browse and download | [media/albums.ts](../services/media/src/albums.ts), [MemberAlbums.tsx](../apps/web/features/MemberAlbums.tsx) | [media-album-db](../tests/media-album-db.test.ts) (opt-in), [media-client](../tests/media-client.test.ts) | photo-view-download | not run | - |
| US-027 Folders and cover thumbnail | [media/folders.ts](../services/media/src/folders.ts) | [media-folders](../tests/media-folders.test.ts), [media-folders-db](../tests/media-folders-db.test.ts) (opt-in), [media-folders-client](../tests/media-folders-client.test.ts) | photo-folder-cover | not run | - |
| US-028 Delete or report a photo | [media/deletions.ts](../services/media/src/deletions.ts), [admin/reports.ts](../services/admin/src/reports.ts), [media/routes.ts](../services/media/src/routes.ts), [useReport.ts](../packages/media-client/useReport.ts), [Reports.tsx](../apps/admin/features/reports/Reports.tsx) | [media-delete](../tests/media-delete.test.ts), [media-delete-db](../tests/media-delete-db.test.ts) (opt-in), [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in), [media-report](../tests/media-report.test.ts), [media-client](../tests/media-client.test.ts) | photo-delete (delete only) | not run | Delete, report (web and phone) and admin removal merged ([#131](https://github.com/Nandha1306/CircleUp/pull/131)); the 26 Dec run predates report and removal |

## Expenses

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-029 Add an expense | [expenses/repository.ts](../services/expenses/src/repository.ts), [expenses/split.ts](../services/expenses/src/split.ts), [Expenses.tsx](../packages/expenses-ui/Expenses.tsx) | [expenses](../tests/expenses.test.ts), [expenses-db](../tests/expenses-db.test.ts) (opt-in), [expense-ui](../tests/expense-ui.test.ts) | expense-equal, fixed, percent | not run | - |
| US-030 Balances and simplified debts | [expenses/balances.ts](../services/expenses/src/balances.ts) | [expense-balances](../tests/expense-balances.test.ts) | expense-balances | not run | - |
| US-031 Settle up | [expenses/settlements.ts](../services/expenses/src/settlements.ts) | [expense-settlements-db](../tests/expense-settlements-db.test.ts) (opt-in) | expense-settlement-confirm | not run | Records a payment; no money moves |
| US-032 Edit or delete an expense | [expenses/repository.ts](../services/expenses/src/repository.ts), [Expenses.tsx](../packages/expenses-ui/Expenses.tsx) | [expenses-db](../tests/expenses-db.test.ts) (opt-in) | - | not run | - |
| US-033 Parent payment request | [expenses/parent-payments.ts](../services/expenses/src/parent-payments.ts), [expenses/parent-payment-routes.ts](../services/expenses/src/parent-payment-routes.ts) | [parent-payment-requests-db](../tests/parent-payment-requests-db.test.ts) (opt-in), [parent-payment-api](../tests/parent-payment-api.test.ts) | - | not run | - |
| US-034 Teacher split-ups | [groups/school-expense.ts](../services/groups/src/school-expense.ts), [TeacherSplit.tsx](../packages/expenses-ui/TeacherSplit.tsx) | [teacher-splits-db](../tests/teacher-splits-db.test.ts) (opt-in), [teacher-splits-ui](../tests/teacher-splits-ui.test.ts) | - | not run | - |
| US-035 Payment reminders | [expenses/payment-reminders.ts](../services/expenses/src/payment-reminders.ts), [notifications/payment-reminders.ts](../services/notifications/src/payment-reminders.ts) | [payment-reminders-db](../tests/payment-reminders-db.test.ts) (opt-in) | - | not run | - |

## Calls

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-036 Group call | [calls/calls.ts](../services/calls/src/calls.ts), [Calls.tsx](../packages/calls-ui/Calls.tsx), [GroupCalls.tsx](../apps/mobile/features/calls/GroupCalls.tsx) | [calls-db](../tests/calls-db.test.ts) (opt-in), [calls-ui](../tests/calls-ui.test.ts), [calls-web](../tests/calls-web.test.ts) (opt-in), [mobile-calls](../tests/mobile-calls.test.ts) | call-video-join-media-leave (fake camera) | not run | - |
| US-037 Ringing, answer and decline | [calls/calls.ts](../services/calls/src/calls.ts), [IncomingCalls.tsx](../packages/calls-ui/IncomingCalls.tsx), [PhoneRinging.tsx](../apps/mobile/features/calls/PhoneRinging.tsx) | [calls-db](../tests/calls-db.test.ts) (opt-in), [phone-ringing](../tests/phone-ringing.test.mjs) | call-ringing-decline | pass: one phone, synthetic caller, 27 Dec | No ringing when the app is closed |
| US-038 One-to-one calls | [calls/routes.ts](../services/calls/src/routes.ts) | [calls-ui](../tests/calls-ui.test.ts), [calls-db](../tests/calls-db.test.ts) (opt-in) | - | not run | - |
| US-039 Call resilience | [controller.ts](../packages/calls-ui/controller.ts), [calls/sweeper.ts](../services/calls/src/sweeper.ts) | [calls-ui](../tests/calls-ui.test.ts), [calls-db](../tests/calls-db.test.ts) (opt-in) | - | not run | Reconnect on a real network not verified |

## Events

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-040 Create an event | [events/routes.ts](../services/events/src/routes.ts), [events/repository.ts](../services/events/src/repository.ts), [GroupEvents.tsx](../apps/web/features/GroupEvents.tsx), [GroupEvents.tsx](../apps/mobile/features/GroupEvents.tsx) | [events-ui](../tests/events-ui.test.ts) | event-create-* | pass: two browsers, 24 Dec | - |
| US-041 RSVP | [events/repository.ts](../services/events/src/repository.ts) | [events-ui](../tests/events-ui.test.ts) | event-rsvp-* | pass: two browsers, 24 Dec | - |
| US-042 Reminders | [events/repository.ts](../services/events/src/repository.ts), [notifications/announcements.ts](../services/notifications/src/announcements.ts) | [announcement-inbox](../tests/announcement-inbox.test.ts) (opt-in), [reminder-contract](../tests/reminder-contract.test.ts) | event-reminder-live-due FAIL on new circle; seeded PASS | pass, 25 Dec | The new-circle failure was a local launcher wiring defect; fix not re-verified here |
| US-043 Call the group for the event | [events/calls.ts](../services/events/src/calls.ts), [events/repository.ts](../services/events/src/repository.ts) | [events-call-routes](../tests/events-call-routes.test.ts), [events-calls](../tests/events-calls.test.ts), [event-notify-ui](../tests/event-notify-ui.test.ts), [event-start-ui](../tests/event-start-ui.test.ts) | event-seeded-notification | pass: notify only, 24 Dec | Start call button: web only, not hand tested |
| US-044 Recommended places | [admin/catalog.ts](../services/admin/src/catalog.ts), [usePlaces.ts](../packages/events-ui/usePlaces.ts) | [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in) | - | not run | - |

## Polls

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-045 Create a place poll | [events/polls.ts](../services/events/src/polls.ts), [events/poll-routes.ts](../services/events/src/poll-routes.ts), [GroupPolls.tsx](../apps/web/features/GroupPolls.tsx), [GroupPolls.tsx](../apps/mobile/features/GroupPolls.tsx) | [polls-routes](../tests/polls-routes.test.ts), [polls-ui](../tests/polls-ui.test.ts), [polls-member-auth](../tests/polls-member-auth.test.ts) | poll-create-ui | not run | - |
| US-046 Vote | [events/polls.ts](../services/events/src/polls.ts) | [polls-routes](../tests/polls-routes.test.ts), [polls-ui](../tests/polls-ui.test.ts) | poll-vote-change | not run | - |
| US-047 Close the poll and create the event | [events/poll-closing.ts](../services/events/src/poll-closing.ts), [winner.ts](../packages/events-ui/winner.ts) | [winner-event](../tests/winner-event.test.ts), [winner-event-routes](../tests/winner-event-routes.test.ts), [poll-inbox-db](../tests/poll-inbox-db.test.ts) (opt-in) | poll-winner, tie, no-votes | not run | - |

## Notifications and safety

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-048 Notifications | [notifications/routes.ts](../services/notifications/src/routes.ts), [notifications/writes.ts](../services/notifications/src/writes.ts), [notifications/browser-push.ts](../services/notifications/src/browser-push.ts), [Inbox.tsx](../apps/web/features/notifications/Inbox.tsx), [MobileInbox.tsx](../apps/mobile/features/auth/MobileInbox.tsx) | [notifications](../tests/notifications.test.ts), [notification-delivery](../tests/notification-delivery.test.ts), [browser-push](../tests/browser-push.test.ts) (opt-in), [mobile-notifications](../tests/mobile-notifications.test.ts), [activity database](../tests/activity-notices-db.test.ts) (opt-in) | event-seeded-notification | pass: announcements, 26 Dec | PR235 also merges chat notices with an Open chat action, sender/active-reader exclusion and one unread notice per circle. Direct chat reading does not immediately mark the notice read; new physical/deployed provider acceptance remains pending |
| US-049 Report and block | [groups/blocks.ts](../services/groups/src/blocks.ts), [admin/reports.ts](../services/admin/src/reports.ts), [Report.tsx](../packages/groups-ui/Report.tsx), [Location routes](../services/location/src/routes.ts) | [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in), [arrival-live](../tests/arrival-live.test.ts) (opt-in), [calls-db](../tests/calls-db.test.ts) (opt-in), [location-blocks](../tests/location-blocks.test.ts) (opt-in) | - | not run | PR235 adds mutual position/pin filtering outside school classes; shares keep running and school rules remain. Members still see each other's identities in the member list. Existing author-reported database evidence is not physical acceptance of this change |

## Chat (added after the original stories)

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| Chat in a circle | [groups/messages.ts](../services/groups/src/messages.ts), [useChat.ts](../packages/chat-ui/useChat.ts), [web](../apps/web/features/GroupChat.tsx), [mobile](../apps/mobile/features/GroupChat.tsx) | [group-chat-db](../tests/group-chat-db.test.ts) (opt-in), [chat-ui](../tests/chat-ui.test.ts), [release-member-integration](../tests/release-member-integration.test.ts) (runs in CI with `pnpm integration:verify`) | - | not run | See [status](13-status-and-next-steps.md) |
| Hide disabled circle features (V2) | [availability hook](../packages/groups-ui/feature-availability.ts), [web tabs](../apps/web/features/CircleLayout.tsx), [phone tabs](../apps/mobile/features/shell/PhoneCircleLayout.tsx) | [availability UI](../tests/feature-availability-ui.test.mjs), [Groups browser](../tests/groups-web.test.ts) (opt-in) | - | not run | See [V2 evidence](evidence/niviya/v2-disabled-feature-tabs.md); only an explicit false answer hides a feature |

## Admin portal

| Story | Code | Automated test | Scripted run | Hand test | Note |
| --- | --- | --- | --- | --- | --- |
| US-050 Admin sign-in | [identity/admin.ts](../services/identity/src/admin.ts) | [a06-admin](../tests/a06-admin.test.ts), [a06-providers](../tests/a06-providers.test.ts) (opt-in), [identity-admin-origin](../tests/identity-admin-origin.test.ts) | - | pass | - |
| US-051 Configure rules | [identity/policies.ts](../services/identity/src/policies.ts), [groups/policies.ts](../services/groups/src/policies.ts), [calls/policies.ts](../services/calls/src/policies.ts), [Editor.tsx](../apps/admin/features/policies/Editor.tsx) | [identity-policies-db](../tests/identity-policies-db.test.ts) (opt-in), [expense-policies-db](../tests/expense-policies-db.test.ts) (opt-in), [browser-policy-conditional](../tests/browser-policy-conditional.test.ts), [calls](../tests/calls.test.ts) | - | not run | Admin page for call limits merged ([#130](https://github.com/Nandha1306/CircleUp/pull/130)). Expenses, events and calls have history and restore ([calls test](../tests/calls-policy-history-db.test.ts), [events test](../tests/events-policy-db.test.ts), opt-in) |
| US-052 Toggle features | [events/policies.ts](../services/events/src/policies.ts), [expenses/policy-routes.ts](../services/expenses/src/policy-routes.ts), [Editor.tsx](../apps/admin/features/policies/Editor.tsx) | [events-policy-db](../tests/events-policy-db.test.ts) (opt-in), [expense-policy-http](../tests/expense-policy-http.test.ts) (opt-in) | - | not run | Calls on/off is on the admin Calls page ([#130](https://github.com/Nandha1306/CircleUp/pull/130)) |
| US-053 Manage users | [identity/admin-users.ts](../services/identity/src/admin-users.ts), [Users.tsx](../apps/admin/features/users/Users.tsx) | [admin-users](../tests/admin-users.test.ts), [admin-users-db](../tests/admin-users-db.test.ts) (opt-in) | - | pass | - |
| US-054 Manage groups | [groups/admin-groups.ts](../services/groups/src/admin-groups.ts), [Groups.tsx](../apps/admin/features/groups/Groups.tsx) | [admin-groups](../tests/admin-groups.test.ts), [admin-groups-db](../tests/admin-groups-db.test.ts) (opt-in) | - | not run | - |
| US-055 Handle reports | [admin/reports.ts](../services/admin/src/reports.ts), [Reports.tsx](../apps/admin/features/reports/Reports.tsx), [target checks](../services/admin/src/report-targets.ts) | [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in) | - | not run | PR235 validates user/group/message targets when the Groups dependency is configured and answers. Photo/call targets remain unchecked; missing configuration or dependency failure accepts the report. The report decision records status; photo/message removal uses separate audited routes |
| US-056 Organizations and rosters | [admin/catalog.ts](../services/admin/src/catalog.ts), [Organizations.tsx](../apps/admin/features/organizations/Organizations.tsx), [groups/classes.ts](../services/groups/src/classes.ts) | [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in), [group-roster](../tests/group-roster.test.ts) | - | not run | Organizations: admin page. Rosters: teacher screen, not admin |
| US-057 Curate recommended places | [admin/catalog.ts](../services/admin/src/catalog.ts), [Places.tsx](../apps/admin/features/places/Places.tsx) | [admin-reports-db](../tests/admin-reports-db.test.ts) (opt-in) | - | not run | - |
| US-058 Audit log and dashboard | [admin/routes.ts](../services/admin/src/routes.ts), [Editor.tsx](../apps/admin/features/policies/Editor.tsx), [Dashboard.tsx](../apps/admin/features/dashboard/Dashboard.tsx), [totals.ts](../packages/member-auth/totals.ts) | [admin-reports-db](../tests/admin-reports-db.test.ts), [admin-totals-identity-db](../tests/admin-totals-identity-db.test.ts), [admin-totals-groups-db](../tests/admin-totals-groups-db.test.ts), [admin-totals-calls-db](../tests/admin-totals-calls-db.test.ts) (opt-in), [admin-dashboard-ui](../tests/admin-dashboard-ui.test.ts) | - | not run | Audit list was there. The dashboard page (CU-091) is merged; not yet checked by hand |

## Remaining-work evidence

| Task | Evidence | Status |
| --- | --- | --- |
| Niviya F14 — event and poll ordering | [F14 verification and UI fixture](evidence/niviya/f14-event-poll-order.md) | Focused implementation complete; full `pnpm check` pending Brain run |
| F15 — Inbox first load | [Implementation and synthetic browser screenshot](evidence/niviya/f15-inbox-first-load.md) | Focused UI/API, lint and typecheck results are listed in the task evidence. |

## Summary

| Measure | Count |
| --- | --- |
| Stories in the original plan (chat is extra) | 58 |
| With some hand-test record (several are partial, see the cell) | 9 |
| Hand test not run | 49 |

Not verified for any story: deployed (cloud) environment, iOS, production signing. S3 storage is on hold ([decisions](team-tasks/approved-demo-decisions.md)).

## Remaining-work implementation records

[V1 scoped chat switch](evidence/niviya/v1-chat-switch.md) records local automated verification. Independent hand review, deployment and merge remain pending.
