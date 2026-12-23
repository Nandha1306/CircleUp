# Team tasks: 23 to 28 December 2026

This is the working plan for finishing CircleUp. Development ends on 27 December and the demo is on 28 December. It is a plan, not proof that anything is finished. The master Tracker, linked in the [docs README](../README.md), holds the current status.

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
- Calls and events move from Mohan to Nandha and Niviya once the team agrees. The Tracker still shows Mohan as their owner.

## How to follow it

1. Pull the latest `release` and open your own file above.
2. Send your coding agent the line in step 2 of "How to work" in that file.
3. Check the agent's plan, then let it build one task.
4. Test the result yourself, then open a small PR to `release`.
5. Ask for a review, merge when CI is green, and update your row in the Tracker.
6. Start a new agent chat for the next task.

The brief's main features come first. Start polls and the APP-US stories only after your main feature is merged. Polls, folders and photo delete still need an agreed API contract before coding.
