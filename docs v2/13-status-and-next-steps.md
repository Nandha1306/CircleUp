# Status and next steps

**Updated:** 29 December 2026 · **Demo:** about 31 December 2026

All planned features are built, and chat is added. The newest work is on the local branch `docs/audit-learning-cleanup`: it is **not committed, reviewed or merged**. Nothing in it has run in staging or on a phone.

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
