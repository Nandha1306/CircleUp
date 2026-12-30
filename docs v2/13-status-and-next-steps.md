# Status and next steps

**Updated:** 30 December 2026, 15:45 · `release` at `fa73a30` · **Demo:** about 31 December 2026

The planned stories are built, and chat is added. Some things in the newer design are not (see [Marked for future](#marked-for-future)). Pull requests [#163](https://github.com/Nandha1306/CircleUp/pull/163) to [#193](https://github.com/Nandha1306/CircleUp/pull/193), [#195](https://github.com/Nandha1306/CircleUp/pull/195) to [#199](https://github.com/Nandha1306/CircleUp/pull/199), [#202](https://github.com/Nandha1306/CircleUp/pull/202) and [#203](https://github.com/Nandha1306/CircleUp/pull/203) are merged into `release`. The GitHub check of `8c70b77` passed, including the ten Docker images.

The main journeys were tried on two Android phones and in Chrome on 30 December (see [Checks](#checks)). Nothing has run in staging.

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

1. Do the hand tests that are still open in [Remaining work](remaining-work/README.md).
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

**Two Android phones, 30 December**, against a local test server with made-up accounts (Android 16 over USB, Android 15 over Wi-Fi):

| Tried | Result |
| --- | --- |
| Sign-in, joining by link, chat both ways, "Seen by", photo in chat, expense with the number keyboard | Passed |
| Call: rings within 5 s, answer, mute shown on the other phone, video, call nobody answers, "End for everyone" asks first | Passed |
| Live location with the app open and in the background, seen on the other phone | Passed |
| A 9.9 MB photo while changing tabs | Passed, 5.4 s on the local network, not 4G |
| Arrival alert | Passed, after the fix in [#202](https://github.com/Nandha1306/CircleUp/pull/202) |
| Ringing on a locked phone | Not possible yet, see above |

**Chrome, 30 December:** US-025 to US-035, inbox notices, and the fixes F1 to F3 and F13 passed.

**Faults found that day, fixed and merged:**

| Fault | Pull request |
| --- | --- |
| Every 15 minutes an open circle closed with "You are no longer a member", and a running call dropped. Web and phone. Checked again: a call stayed up while both sign-ins renewed | [#198](https://github.com/Nandha1306/CircleUp/pull/198) |
| Error message about a notification sound | [#199](https://github.com/Nandha1306/CircleUp/pull/199) |
| Arrival alerts often did not come | [#202](https://github.com/Nandha1306/CircleUp/pull/202) |
| Hints in empty fields invisible in dark mode | [#203](https://github.com/Nandha1306/CircleUp/pull/203) |

**Not fixed:** a debt can be recorded and confirmed twice, because the receiver confirms each payment. Changing the phone's text size signs the member out.

Each person's hand tests are at the end of their list in [Remaining work](remaining-work/README.md). The shared checks are [here](remaining-work/README.md#other-checks-on-thursday). Also open:

| Check | Owner |
| --- | --- |
| Sign-in and invitation emails to a real address | Nandha, Pavi |
| Android notices with a real Firebase project | Niviya, with Pavi's project |
| Screen reader and keyboard-only use | Niviya |
| Speed targets: join under 2 s, location under 3 s, call under 5 s, a 10 MB photo under 5 s on 4G | Owner of each feature |
| Production: the `production` environment in GitHub with a required reviewer, before the Terraform workflow runs | Nandha |
| 8 people in one call; 5,000 people online and 500 calls | Everyone; the load test needs staging |

[scripts/load](../scripts/load/README.md) measures up to 200 users on one computer. It does not prove the last target.

## Known gaps

See [known gaps with no owner](remaining-work/README.md#known-gaps-with-no-owner-yet). Nandha decides whether any must be fixed this week.

## Decisions

Settled for this week in [Remaining work](remaining-work/README.md#decisions-already-settled-nobody-waits). Still open for later: the public web address, and whether to pay for an Apple account.

## Keep this file useful

Change it in the same pull request as the work. **Built** means merged with passing tests. **Checked** means a person tried it. Do not mix them.
