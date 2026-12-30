# Status and next steps

**Updated:** 30 December 2026, afternoon · `release` at `8c70b77` · **Demo:** about 31 December 2026

The planned stories are built, and chat is added. Some things in the newer design are not (see [Marked for future](#marked-for-future)). Pull requests [#163](https://github.com/Nandha1306/CircleUp/pull/163) to [#193](https://github.com/Nandha1306/CircleUp/pull/193) are all merged into `release`. The GitHub check of `release` at `8c70b77` passed, including the ten Docker images.

Most of this work has **not been tried by a person**. Nothing has run in staging.

## Built and merged, not all checked

| Work | What is in `release` | Still to check |
| --- | --- | --- |
| New design | Web, admin and phone screens are redesigned, with some differences | Phone screens, large text, keyboard only, screen reader |
| Chat | Messages, photos, typing and read marks, message reports, admin on/off switch | By hand on web and phone |
| Calls | Android notice for a closed or locked phone, start a call from a phone event, ask before "End for everyone" | Needs real phones. Ringing also needs Firebase |
| Safety and accounts | Confirm before remove, transfer and leave; a parent hands a teen to another parent; parent lock on a teen's notices; a student cannot become owner of a school class | By hand |
| Features switched off | Their tabs are hidden on web and phone | By hand |
| Fixes | Chat opens at the newest message, Home reloads, upcoming events and newest polls first, inbox loads on opening, phone map and photo upload fixes | By hand |
| Builds | `https` invite links in the Android app; iPhone simulator build | Links need the real web address. iPhone is not tested on one |

The "failing chat step" in the release journey test was changed in [#163](https://github.com/Nandha1306/CircleUp/pull/163). The journey itself has not been run on the final `release` (`pnpm integration:verify`).

Some optional browser scripts in `tests/acceptance` were failing when last run, and CI does not run them: `expenses-browser` ([#185](https://github.com/Nandha1306/CircleUp/pull/185)), `groups-shell` and `browser.mjs` ([#163](https://github.com/Nandha1306/CircleUp/pull/163)).

The task ticks for Nandha and Mohan are in [Remaining work](remaining-work/README.md). The lists for Pavi and Niviya are not fully ticked, although most of their work is merged.

## Not possible yet

| What | Waiting for |
| --- | --- |
| Ringing on a locked phone | Pavi's Firebase file |
| `https` invite links opening the app | The real web address |
| iPhone | It builds for the simulator. Never tested on one |
| 5,000 people online | Staging |

## Marked for future

These are in the design and are **not built**. Most need a new server route, field or rule.

| Area | Not built |
| --- | --- |
| Under-18 and family | Emailing a parent and "Send again"; parent links a child by code or email; child's age, past requests; opened-invite tracking and adding students to an existing class |
| Groups | Invitation preview details; cancel a pending invite; joined date; extra approval details; circle home summary on the phone |
| Chat, polls, events, calls | Pick a tie winner (rejected by an earlier decision); delete a poll; poll creator name; mark voters as going; start a call by itself when an event starts (an "At start" reminder already exists); a separate on/off switch for polls; caller name on the phone's ringing bar, and event name on a ringing call |
| Money | Edit and schedule a reminder; note to a parent |
| Photos and location | Uploader and date; folder counts; storage used; upload into a folder by any member; 1 and 8 hour sharing |
| Account and safety | Profile pictures; blocked people page; own report list and outcome notice; notice categories and quiet hours; emailed data export; automatic owner transfer (today only when an owner's account is deleted) |
| Admin | Extra columns on reports, users and groups; teacher, place and organization details; audit filters and download; combined rule history; recover a lost authenticator |

## Do next, in this order

1. Continue the phone tests (see below). Report each problem to the owner of that feature the same day.
2. Get Pavi's Firebase file, then build again and test ringing and Android notices.
3. Small fixes, only if there is time: F17 to F19 in [Niviya's list](remaining-work/niviya.md#fixes-found-in-the-code-scan-29-december) are not built.
4. **Feature freeze: Thursday 31 December, 12:00.** Only bug fixes after that.
5. Run `pnpm check` and `pnpm integration:verify` on the final `release`.
6. Make the final phone build and do the hand tests.
7. Fix what they find, then rehearse the demo.
8. Deploy all services from one commit, using [Staging](12-staging.md):
   - Run the new migrations before the new services: Groups `017` to `019`, Admin `004`, Identity `011`, Notifications `009` and `010`.
   - Deploy Realtime before Calls.
   - Build the gateway routes again from [openapi.json](openapi.json).

## Checks

**Started:** phone tests began on 30 December at 14:00 on one Android 16 phone. The app from `8c70b77` was built and installed, and it signs in over HTTPS to a local test server. Nothing else is confirmed on a phone yet.

Each person's hand tests are at the end of their list in [Remaining work](remaining-work/README.md). The shared checks are [here](remaining-work/README.md#other-checks-on-thursday). Also open:

| Check | Owner |
| --- | --- |
| Two phones: chat, calls, live location, arrival alert | Mohan, Pavi |
| Sign-in and invitation emails to a real address | Nandha, Pavi |
| Android notices with a real Firebase project | Niviya, with Pavi's project |
| Screen reader and keyboard-only use | Niviya |
| Speed targets: join under 2 s, location under 3 s, call under 5 s, a 10 MB photo under 5 s on 4G | Owner of each feature |
| 8 people in one call; 5,000 people online and 500 calls | Everyone; the load test needs staging |

[scripts/load](../scripts/load/README.md) measures up to 200 users on one computer. It does not prove the last target.

## Known gaps

See [known gaps with no owner](remaining-work/README.md#known-gaps-with-no-owner-yet). Nandha decides whether any must be fixed this week.

## Decisions

Settled for this week in [Remaining work](remaining-work/README.md#decisions-already-settled-nobody-waits). Still open for later: the public web address, and whether to pay for an Apple account.

## Keep this file useful

Change it in the same pull request as the work. **Built** means merged with passing tests. **Checked** means a person tried it. Do not mix them.
