# Status and next steps

**Updated:** 29 December 2026 · **Demo:** about 31 December 2026

The planned stories are built, and chat is added. Some screens in the newer design are not (see [Marked for future](#marked-for-future)). The newest work is on the local branch `docs/audit-learning-cleanup`: it is **not committed, reviewed or merged**. Nothing in it has run in staging or on a phone.

## Built, but not merged yet

| Work | What works | What is left |
| --- | --- | --- |
| New design from the UI PDF (29 December) | Web, admin and phone screens are redesigned, with some differences. Unit tests, type check and lint pass | Phone screens have not been seen on a device; browser journey tests not run since the change; several design details need new server routes (profile pictures, cancel invite, storage used) |
| Chat on web and phone | Server and screens. The database and screen tests pass | One browser test step fails: it finds no message right after sending. The test may be checking too early; the cause is not confirmed. No phone check |
| Unread count on the Notifications menu | Web and phone | A hand check |
| Names of people who answered an event | Web and phone | A hand check |
| More inbox notices, and names in the admin site | Server and screens | A hand check |
| "Is this feature on?" routes for five features | Server only | No screen uses them yet |
| Missing workers and migration commands for staging | Code and Dockerfiles | The Docker images were not built |

[Pull request #162](https://github.com/Nandha1306/CircleUp/pull/162) (announcement delivery) was merged on 29 December. The rest of this work is not merged.

## Screen design (188 pages), 29 December

From branch `feat/design-screens`. Gaps that need only app code were added; the phone circle home summary is app-only work that is **still missing**.

| Area | Added (web and phone unless said) |
| --- | --- |
| Sign-in | Web: separate email and code steps, resend countdown, terms checkbox |
| Circle tabs | Polls tab on web; Chat and Polls tabs on phone |
| Chat and polls | Character counter, delete confirm, open and closed polls, winner headline, ask or vote again |
| Money | Expense detail (web and phone use the shared screen), clearer confirms, retry, split preview |
| Photos and map | Upload queue with retry, photo view, send my spot once, 2 or 15 minute choice on web |
| Safety and account | Block confirm, report reasons, delete-account consequences, phone profile, mark all loaded notices read, join panel shown to existing members on web |
| Admin | Empty states, restore-rules confirm, "needs an answer" and "changed lately" |

Lint, type check, contracts and build pass. In the full unit run, 2 of 144 test files timed out under load and passed when run alone. Of seven self-contained browser scripts, four pass (album delete, folder cover, polls, winner event). `expenses` and `groups-shell` fail the same way as before this work, and `browser.mjs` looks for a `New member` checkbox that the code no longer has. The live journeys were **not run**, and nothing was seen on a phone or compared by eye with the design. Loading, error and removed-member states are not the full design layout on every screen.

## Marked for future

These are in the design and are **not built**. Each needs a new server route, field or rule.

| Area | Not built |
| --- | --- |
| Under-18 and family | Emailing a parent and "Send again"; parent links a child by code or email; child's age, past requests; opened-invite tracking and adding students to a class |
| Groups | Invitation preview details; cancel a pending invite; joined date; extra approval details |
| Chat, polls, events, calls | Pick a tie winner (rejected by an earlier decision); delete a poll; poll creator name; mark voters as going; call or notify when an event starts; turning chat or polls off; caller and event name on a ringing call |
| Money | Edit and schedule a reminder; note to a parent |
| Photos and location | Uploader and date; folder counts; storage used; upload into a folder by any member; 1 and 8 hour sharing |
| Account and safety | Blocked people page; own report list and outcome notice; notice categories and quiet hours; emailed data export; automatic owner transfer |
| Admin | Extra columns on reports, users and groups; teacher, place and organization details; audit filters and download; combined rule history; recover a lost authenticator |

## Do next, in this order

1. Fix or explain the failing chat step in [release-member-integration.test.ts](../tests/release-member-integration.test.ts).
2. Run `pnpm check` and `pnpm integration:verify` once on the final code. The full unit run passed on 29 December after the redesign started: 924 passed, 449 skipped (database tests).
3. Build all ten Docker images.
4. Commit by area and open the pull request to `release`.
5. Build a new Android app and test chat, calls, location and arrival alerts on two phones.
6. Rehearse the demo.
7. Deploy every service together, using [Staging](12-staging.md). Set up automatic deployment after that works.

## Checks nobody has done yet

| Check | Owner |
| --- | --- |
| The newest version on real phones: chat, ringing, location, arrival alert | Mohan, Pavi |
| Sign-in and invitation emails to a real address | Nandha, Pavi |
| Android notices with a real Firebase project | Niviya |
| Screen reader and keyboard-only use | Niviya |
| Speed targets: join under 2 s, location under 3 s, call under 5 s, a 10 MB photo under 5 s on 4G | Owner of each feature |
| 8 people in one call; 5,000 people online and 500 calls | Everyone; the load test needs staging |

[scripts/load](../scripts/load/README.md) measures up to 200 users on one computer. It does not prove the last target.

## Features still to build

These are planned for this week, no longer for later. Owners, steps and dates are in [Remaining work](remaining-work/README.md). If an owner here differs, that plan is right.

## Decisions

Settled for this week in [Remaining work](remaining-work/README.md#decisions-already-settled-nobody-waits). Still open for later: the public web address, and whether to pay for an Apple account.

## Keep this file useful

Change it in the same pull request as the work. **Built** means merged with passing tests. **Checked** means a person tried it. Do not mix them.
