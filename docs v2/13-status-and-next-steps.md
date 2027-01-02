# Status and next steps

**Updated:** 1 January 2027 · status reconciliation at `release` `8894536cca1e7fd305834f1adf586a68608e5d77` · dated acceptance records below retain their original scope

The planned stories are built, and chat is added. Some things in the newer design are not (see [Marked for future](#marked-for-future)). Pull requests [#163](https://github.com/Nandha1306/CircleUp/pull/163) to [#193](https://github.com/Nandha1306/CircleUp/pull/193), [#195](https://github.com/Nandha1306/CircleUp/pull/195) to [#199](https://github.com/Nandha1306/CircleUp/pull/199), [#202](https://github.com/Nandha1306/CircleUp/pull/202) to [#229](https://github.com/Nandha1306/CircleUp/pull/229) are merged into `release`. All 17 GitHub checks passed on [#214](https://github.com/Nandha1306/CircleUp/pull/214) to [#229](https://github.com/Nandha1306/CircleUp/pull/229).

The main journeys were tried on Android phones and in Chrome on 30 December (see [Checks](#checks)). Nothing has run in staging.

## Built and merged, not all checked

| Work | What is in `release` | Still to check |
| --- | --- | --- |
| New design | Web, admin and phone screens are redesigned, with some differences | Phone screens, large text, keyboard only, screen reader |
| Chat | Messages, photos, typing and read marks, message reports, admin on/off switch | By hand on web and phone |
| Calls | A locked phone wakes up, rings, vibrates and shows a call page with Answer and Decline, without names, and a missed call afterwards; the page also opens over other apps if the member allows it; start a call from a phone event; ask before "End for everyone" | Android 15; more than two people in one call |
| Safety and accounts | Confirm before remove, transfer and leave; a parent hands a teen to another parent; parent lock on a teen's notices; a student cannot become owner of a school class | By hand |
| Features switched off | Their tabs are hidden on web and phone | By hand |
| Fixes | Chat opens at the newest message, Home reloads, upcoming events and newest polls first, inbox loads on opening, phone map and photo upload fixes | By hand |
| Builds | `https` invite links in the Android app; iPhone simulator build | Links need the real web address. iPhone is not tested on one |

The "failing chat step" in the release journey test was changed in [#163](https://github.com/Nandha1306/CircleUp/pull/163). The whole journey (`pnpm integration:verify`) passed on GitHub with `release` after [#224](https://github.com/Nandha1306/CircleUp/pull/224): [CI run of `981455c`](https://github.com/Nandha1306/CircleUp/actions/runs/52808591207). Look at it again after the last merge.

Some optional browser scripts in `tests/acceptance` were failing when last run, and CI does not run them: `expenses-browser` ([#185](https://github.com/Nandha1306/CircleUp/pull/185)), `groups-shell` and `browser.mjs` ([#163](https://github.com/Nandha1306/CircleUp/pull/163)).

The task ticks for Nandha and Mohan are in [Remaining work](remaining-work/README.md). The lists for Pavi and Niviya are not fully ticked, although most of their work is merged.

## Not possible yet

| What | Waiting for |
| --- | --- |
| `https` invite links opening the app | The real web address |
| iPhone | It builds for the simulator. Never tested on one |
| 5,000 people online | Staging |

## Marked for future

These are in the design and are **not built**. Most need a new server route, field or rule.

| Area | Not built |
| --- | --- |
| Under-18 and family | Emailing a parent and "Send again"; parent links a child by code or email; child's age, past requests; opened-invite tracking and adding students to an existing class |
| Groups | Invitation preview details; cancel a pending invite; joined date; extra approval details; circle home summary on the phone |
| Chat, polls, events, calls | Pick a tie winner (rejected by an earlier decision); delete a poll; poll creator name; mark voters as going; start a call by itself when an event starts (an "At start" reminder already exists); a separate on/off switch for polls; event name on a ringing call |
| Money | Edit and schedule a reminder; note to a parent |
| Photos and location | Uploader and date; folder counts; storage used; upload into a folder by any member; 1 and 8 hour sharing |
| Account and safety | Profile pictures; blocked people page; own report list and outcome notice; notice categories and quiet hours; emailed data export; automatic owner transfer (today only when an owner's account is deleted) |
| Admin | Extra columns on reports, users and groups; teacher, place and organization details; audit filters and download; combined rule history; recover a lost authenticator |

## Do next, in this order

1. Do the hand tests that are still open in [Remaining work](remaining-work/README.md).
2. Get the public web address, HTTPS certificate and `assetlinks.json` from DevOps. The final phone build needs them.
3. **Feature freeze: Thursday 31 December, 12:00.** Only bug fixes after that.
4. Run `pnpm check` and `pnpm integration:verify` on the final `release`.
5. Make the final phone build and do the hand tests. Set `EXPO_PUBLIC_LOCATION_INTEGRATION_READY=1`, or location sharing is off. A build with its own code refuses location to `localhost`, so it can only be tested with the real address.
6. Fix what they find, then rehearse the demo.
7. Deploy all services from one commit, using [Staging](12-staging.md):
   - Run the new migrations before the new services: Groups `017` to `019`, Admin `004`, Identity `011`, Notifications `009` and `010`.
   - Deploy Realtime and Notifications before Calls.
   - Deploy Notifications together with the new phone app: the missed call notice needs both.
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
| Ringing on a locked phone (Android 16, real Firebase) | Passed, after [#206](https://github.com/Nandha1306/CircleUp/pull/206), [#212](https://github.com/Nandha1306/CircleUp/pull/212) and [#213](https://github.com/Nandha1306/CircleUp/pull/213). The sound stops with the call, and "Missed call" follows about 1 s later. At first it vibrated only with the app open |
| Call page over the lock screen and over other apps ([#224](https://github.com/Nandha1306/CircleUp/pull/224)) | Passed: page, sound and vibration; Answer asks for the phone's code and joins within about a second; Decline tells the caller. **Limits:** if the app is closed, Decline only silences this phone and the caller is not told. On the test phone the page sometimes opened only with the permission "Display over other apps"; the app asks for it once. Phones of other makers are not tested |
| Screen of 360 × 640: circle list and all seven tabs | Passed, nothing cut off |
| Name of the caller on the ringing screen | Passed ([#220](https://github.com/Nandha1306/CircleUp/pull/220)) |
| US-012 on the phone (Android 16): a parent accepts a teen, hands the teen over, and declines a handover from someone else | Passed |
| US-014: invite by link, email and phone number (Android 16). The SMS button opened the choice of apps, the WhatsApp button opened WhatsApp. No message was sent | Passed |
| Question about notices after a sign-in ([#222](https://github.com/Nandha1306/CircleUp/pull/222)) | Passed |

**Chrome, 30 December:** US-012 (the teen stayed signed in during the whole handover), US-023 (the teacher sees a student only after consent, another student sees nothing, and stopping removes it in 0.7 s), US-013, US-015 to US-018, US-025 to US-035 with the admin side of US-028, inbox notices, the whole chat list, and the fixes F1 to F3, F13, F17 and F18 passed. A removed member lost access in about 0.3 s. Joining by a link took about 0.25 s on one computer.

**Load, 30 December**, on one computer with everything on it ([scripts/load](../scripts/load/README.md)). This is not a staging result:

| Users at once | Half of the answers within | 95% within | Failed |
| --- | --- | --- | --- |
| 10 | 142 ms | 230 ms | 0 |
| 50 | 382 ms | 681 ms | 0 |
| 100 | 748 ms | 1,109 ms | 0 |
| 200 | 1,535 ms | 2,825 ms | 2 of 1,000 (busy, 503) |

**Faults found that day, fixed and merged:**

| Fault | Pull request |
| --- | --- |
| Every 15 minutes an open circle closed with "You are no longer a member", and a running call dropped. Web and phone. Checked again: a call stayed up while both sign-ins renewed | [#198](https://github.com/Nandha1306/CircleUp/pull/198) |
| Error message about a notification sound | [#199](https://github.com/Nandha1306/CircleUp/pull/199) |
| Arrival alerts often did not come | [#202](https://github.com/Nandha1306/CircleUp/pull/202) |
| Hints in empty fields invisible in dark mode | [#203](https://github.com/Nandha1306/CircleUp/pull/203) |
| No clear message without internet | [#205](https://github.com/Nandha1306/CircleUp/pull/205) |
| Notices for the wrong member on a shared phone. Tried on a phone | [#207](https://github.com/Nandha1306/CircleUp/pull/207) |
| "1 members" | [#208](https://github.com/Nandha1306/CircleUp/pull/208) |
| Changing the text size, or closing the phone app, signed the member out | [#209](https://github.com/Nandha1306/CircleUp/pull/209), [#210](https://github.com/Nandha1306/CircleUp/pull/210) |
| The phone app closed when another app's camera started during a call | [#211](https://github.com/Nandha1306/CircleUp/pull/211) |
| A call still "ringing" after it was answered | [#213](https://github.com/Nandha1306/CircleUp/pull/213) |
| A debt could be recorded twice while it waited for confirmation | [#214](https://github.com/Nandha1306/CircleUp/pull/214) |
| New saved pins did not appear while the phone's map was open | [#215](https://github.com/Nandha1306/CircleUp/pull/215) |
| The owner of a circle with one person was told "You are no longer a member" | [#216](https://github.com/Nandha1306/CircleUp/pull/216) |
| "Delete photo" was offered to members who may not delete it | [#217](https://github.com/Nandha1306/CircleUp/pull/217) |
| Empty admin pages and a hidden group form (F17, F18) | [#218](https://github.com/Nandha1306/CircleUp/pull/218) |
| Event and poll errors far from the button on the phone (F19) | [#219](https://github.com/Nandha1306/CircleUp/pull/219) |
| After a sign-in, nothing said that notices and ringing were off | [#222](https://github.com/Nandha1306/CircleUp/pull/222) |
| Web on small screens: stacked tabs, broken words, long circle names wider than the page | [#223](https://github.com/Nandha1306/CircleUp/pull/223), [#226](https://github.com/Nandha1306/CircleUp/pull/226) |
| A locked phone rang without vibrating and without a page to answer | [#224](https://github.com/Nandha1306/CircleUp/pull/224) |
| Raw date on parent requests; the result of an invitation far from its button; parent links hidden behind "Invitations and join links" on the phone | [#225](https://github.com/Nandha1306/CircleUp/pull/225), [#227](https://github.com/Nandha1306/CircleUp/pull/227), [#228](https://github.com/Nandha1306/CircleUp/pull/228) |

**Added on 31 December; merged in release `8894536` as verified on 1 January.**
PR235 merged as `598d4a0`; the closed-app Decline fix was already merged in PR232.
Existing automated evidence is reused here; these changes have not been accepted
on a physical phone merely because they are merged:

- Blocked members no longer see each other's location or pins, outside school classes. Shares keep running and school rules are preserved; both people still appear in the member list. Author-reported database coverage: [location-blocks](../tests/location-blocks.test.ts). Physical verification of this change remains pending.
- The server refuses a second record of a payment that is already waiting.
- Sign-in codes: 30 requests in 10 minutes from one address (gateway test runs in CI).
- A new chat message makes one unread notice per circle and offers Open chat on web/phone; sender and active readers are excluded. Reading the chat without tapping the notice does not immediately mark it read. Actual deployed provider delivery remains unverified; deploy Realtime and Notifications before Groups.
- A report about an unknown or unseen circle, person or message is refused when Admin's Groups target check is configured and answers. Photo/call reports are not checked. Missing configuration or a Groups failure accepts the report; the mTLS settings are in [Staging](12-staging.md).
- The phone asks for a position every 2 seconds while open. The delay is not measured again.
- Decline on a closed app is sent after the app signs in again ([#232](https://github.com/Nandha1306/CircleUp/pull/232)). Not tried on a phone.
- [Data retention](14-data-retention.md) is written down.

PR235's final head `95fc154` passed all 17 hosted checks
([CI](https://github.com/Nandha1306/CircleUp/actions/runs/52910020631)). Its PR
retains the author's earlier local full-check failure: 1,140 passed, 6 failed,
527 skipped; four affected files then passed 17 tests and the build passed. The
full local check was not repeated after the mock fix. This reconciliation did
not rerun those tests, measure location delay or perform physical acceptance.

[Admin names evidence PR234](https://github.com/Nandha1306/CircleUp/pull/234) is
merged as `8894536`; its final head `b5e9bc1` passed all 17 hosted checks
([CI](https://github.com/Nandha1306/CircleUp/actions/runs/52906631996)). Pavi's
three focused local Chrome screen checks and sanitized screenshots are
[recorded here](evidence/pavi/final-acceptance-handover-2026-12-30.md#admin-names-acceptance-evidence--31-december-2026).
Evidence is complete; no explicit acceptance sign-off was recorded in the checked
PR reviews/comments, so formal acceptance by Nandha remains pending.

Accepted limits: a removed member stays in a call for up to 5 seconds; no virus scan or photo moderation.

Each person's hand tests are at the end of their list in [Remaining work](remaining-work/README.md). The shared checks are [here](remaining-work/README.md#other-checks-on-thursday). Also open:

| Check | Owner |
| --- | --- |
| Sign-in and invitation emails to a real address | Nandha, Pavi |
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
