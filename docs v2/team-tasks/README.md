# Team tasks: 23 to 28 December 2026

This is the working plan for finishing CircleUp. Development ends on 27 December and the demo is on 28 December. It is a plan, not proof that anything is finished. The master Tracker, linked in the [docs README](../README.md), holds the current status.

**Current approval:** follow [Nandha's approved demo decisions](approved-demo-decisions.md)
for delivery order, CU-075/123/060 rules, expense stories, reviewers and holds.
Those decisions supersede the historical allocation table below where it differs.

## Who does what

| Person | 23 Dec | 24 Dec | 25 Dec | After the main work is merged |
|---|---|---|---|---|
| [Nandha](nandha.md) | Calls API with local LiveKit | Call screen | Ringing, guardian and teen consent | Student, teacher and parent stories |
| [Mohan](mohan.md) | Expenses: splits and create API | Balances, settling up, screens | Android app on a real phone | Photo delete, folders, polls, payment stories |
| [Pavi](pavi.md) | Roster size limit fix, start the real map | Finish the map, names and links | Location test on a phone | Arrival alerts, teacher tracking |
| [Niviya](niviya.md) | Events: create, list and RSVP API | Event screens | Reminders, inbox, admin moderation | Other admin pages, recommended places |

- **26 Dec:** everyone tests the full journey. No new features after 6 pm.
- **27 Dec:** bug fixes only, code freeze at 1 pm, then two rehearsals.
- DevOps tasks are on hold in the Tracker.
- Calls belong to Nandha and Events to Niviya. Mohan owns the approved poll
  tasks within Events; Pavi owns the member-list RPC needed by poll inbox
  delivery. Reconcile old Tracker ownership rows with this approved split.

## How to follow it

1. Pull the latest `release` and open your own file above.
2. Send your coding agent the line in step 2 of "How to work" in that file.
3. Check the agent's plan, then let it build one task.
4. Test the result yourself, then open a small PR to `release`.
5. Ask for a review, merge when CI is green, and update your row in the Tracker.
6. Start a new agent chat for the next task.

For the newly assigned Location phase, see the
[APP-US-024 integration and APP-US-023 requirements proposals](location-next-phase-proposals.md).
They are proposals only and do not authorize shared-interface or Teacher
Tracking implementation.

For the release dependency audit and new disposable Arrival Alerts checks, see
[Pavi's 26 December integration readiness](pavi-arrival-readiness-2026-12-26.md).

The [Pavi/Mohan Android acceptance handoff](pavi-mohan-android-acceptance-2026-12-26.md)
prepares physical-device checks without retrying compilation. Outstanding
Teacher Tracking approvals are consolidated in the proposal's
[decision register](location-next-phase-proposals.md#teacher-tracking-decision-register--26-december).

The approved main features and physical-phone acceptance come first. Photo
delete, folders and CU-074 poll APIs are now in release. CU-075's close API and
event are approved in the decision record. CU-123, CU-060 and expense stories
follow its stated order; do not revive older missing-contract assumptions.

[Pavi?s isolated Groups/Location acceptance record ? 26 December](pavi-acceptance-2026-12-26.md) records the exact release candidate, local runtime profile, browser results, local fixes and remaining owner handoffs.

[Notifications handoff for Niviya](pavi-notifications-handoff-2026-12-26.md) contains the three fresh-circle failures, reproduction steps and passing seeded controls.
