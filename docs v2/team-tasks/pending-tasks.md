# CircleUp: everything the project still needs

**Updated:** 27 December 2026 · **Demo:** 28 December 2026 · **Code:** branch `release`, after PRs #129, #130, #131, #132, #133 and #134

The main features are built and merged into `release`. A few smaller parts are missing, and
nothing is deployed on the internet yet. This file lists all of it.

**Done on 27 December** (merged, checked by automated tests, **not** yet by hand):

| Done | PR |
|---|---|
| The phone stops vibrating when you leave the app during a call | [#129](https://github.com/Nandha1306/CircleUp/pull/129) |
| Admin page for call limits | [#130](https://github.com/Nandha1306/CircleUp/pull/130) |
| Report a photo, and an admin can remove it | [#131](https://github.com/Nandha1306/CircleUp/pull/131) |
| Documents: story evidence, rules, decisions, threats | [#133](https://github.com/Nandha1306/CircleUp/pull/133) |
| Demo script and corrected handbook | [#134](https://github.com/Nandha1306/CircleUp/pull/134) |
| Inbox notices for new expenses, confirmed payments and new photos | [#132](https://github.com/Nandha1306/CircleUp/pull/132) |

| Your question | Go to |
|---|---|
| What do I do today? | [Part 1](#1-must-do-before-the-demo). Find your name and fill in the Result column |
| Which features are finished? | [Part 2](#2-every-feature-and-its-status) |
| What should we not promise in the demo? | [Part 3](#3-features-still-to-build) |
| What does DevOps need to do? | [Part 4](#4-hosting-and-operations-devops) |
| Which speed and safety results must we prove? | [Part 5](#5-results-we-must-prove) |
| Which documents are missing? | [Part 6](#6-documents-to-finish) |
| Which decisions are open? | [Part 7](#7-decisions-we-need) |

Codes such as CU-058 and US-040 are the task and story numbers in the
[full plan](../CircleUp%20-%20Full%20App%20Plan%20-%2018%20to%2027%20Dec%202026.xlsx). Its statuses are
behind the code, so use this file for the current status.

## Plan for today, 27 December

| Time | What | Who |
|---|---|---|
| Before 2 pm | Browser tests (tasks 1 to 7) | Everyone |
| 2 pm | Build the phone app and test it (tasks 8 to 11) | Mohan, Pavi |
| 2 to 6 pm | Fix bugs only. No new features | Everyone |
| **6 pm** | **Code freeze.** Nothing is merged into `release` after this | Everyone |
| After 6 pm | Merge `release` into `main` once | Nandha |
| 7 to 10 pm | Two full rehearsals | Everyone |

## 1. Must do before the demo

Write **PASS**, **FAIL** or **BLOCKED** in the Result column. "Suggested" means nobody
has agreed to the task yet.

### In the browser

| # | Task | How to check it | Who | Result |
|---|---|---|---|---|
| 1 | Full journey, twice | Sign in, create a circle, invite someone, then use photos, location, an expense, an event, a poll and a call. Nothing should need a page refresh or a second try | Everyone | PASS — automated browser-only R2/R3, 16 rows each; Android/physical sound excluded. Evidence: [27 Dec record](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 2 | Recommended places | In the admin site, open the places page and add a place. In the member app, create an event and pick that place. Also try "Places near me" | Niviya | PASS (automated Chrome). [Results](../evidence/pavi/demo-2026-12-27/second-run.md) |
| 3 | Event settings, regions and organizations | In the admin site, change an event setting and save it. Add a region name and an organization name. Check that they are suggested on the settings pages | Niviya | PASS (automated Chrome). [Results](../evidence/pavi/demo-2026-12-27/second-run.md) |
| 4 | Teacher sees a class | Follow [Test the teacher feature](#test-the-teacher-feature) below | Pavi | PASS — setup/class creation passed once; existing-class privacy walkthrough repeated in browser R2/R3. No physical-device claim. See [27 Dec record](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 5 | Browser notices | In Chrome: Notifications → "Turn on notifications in this browser" → Allow. From another account, close a poll in a shared circle. A notice should appear | Niviya | PASS (automated Chrome, real Chrome notice). [Results](../evidence/pavi/demo-2026-12-27/second-run.md) |
| 6 | Block a person | Block someone who shares a circle with you. They cannot call you one-to-one, and you get no notices caused by them. Both of you stay in the circle. Then unblock | Nandha (suggested) | PASS (automated Chrome). [Results](../evidence/pavi/demo-2026-12-27/second-run.md) |
| 7 | Real sign-in emails | Needs a Brevo key on the demo computer. Request a code for a real email address and check that it arrives. [Setup steps](../../learning/notifications/08-brevo-email.md#real-emails-on-the-demo-computer) | Nandha | |

### On real phones

Mohan already tested an earlier version on two phones: sign-in, calls with sound and
video, expenses, photos and polls worked. The newest version has **not** run on a phone.

| # | Task | How to check it | Who | Result |
|---|---|---|---|---|
| 8 | Build a new app | Build from the latest `release`. [Build guide](../../learning/mobile/08-android-device-build.md) | Mohan | PASS for the build: phone (`arm64-v8a`) and emulator debug apps built from `9110cde` on Pavi's laptop. Not installed or tested on a phone |
| 9 | Location sharing | Test this first, because two people changed this screen. Start, stop, let it run out, and sign out while sharing. In a school class, "Continue in background" must be off | Mohan, Pavi | BLOCKED — no Android device attached; browser fake-location results do not satisfy phone lifecycle acceptance. Android precheck is recorded in the [27 Dec record](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 10 | Incoming call | With the app open, call the phone. It should show the call and vibrate. There is no ringtone sound yet | Mohan | |
| 11 | Arrival alert | Save a pin, share with an arrival alert, and reach the pin. The other members get a message in their inbox | Pavi | BLOCKED on phone — no Android device attached. Local browser/inbox PASS (sender 0, recipients 1/1, no duplicate); production delivery disabled. Existing CU-127 phone evidence does not cover this flow. See [27 Dec record](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |

If the phone build fails, we show the demo in browsers only.

### Demo preparation

| # | Task | Who | Result |
|---|---|---|---|
| 12 | Rehearse the [demo script](../../learning/demo/10-demo-script.md) and correct what does not match | Everyone | BLOCKED for the full device-inclusive/team rehearsal — browser-only automated rehearsal passed twice (R2/R3); no spoken presentation or physical-sound acceptance claimed. See [27 Dec record](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 13 | Try the new inbox notices: add an expense, confirm a payment and add a photo, then open **Notifications** as another member | Niviya | PASS (automated Chrome). [Morning run](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 14 | Try the new features by hand: set the call limit to 2 and add a third person; report a photo and remove it in the admin site | Niviya, Mohan | PASS in Pavi's independent automated browser acceptance — cap 2 rejected the third participant; synthetic photo reported, admin removed/resolved. Owner handoff prepared; no owner acknowledgement or physical-device pass claimed. [Evidence](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md) |
| 15 | Decide how to show calls. Suggestion: two browsers, with phones as an extra | Nandha | DECIDED: two browsers, as Nandha asked in the 27 December plan |
| 16 | On the morning of 28 December, get the latest code and restart the app. Its certificates last only one day | Nandha | |

### Test the teacher feature

1. In the admin site, open **Teachers** and mark one account as a teacher.
2. Sign in as that teacher and create a class from a list of student emails.
3. Two adult students accept and share their location in the class.
4. **Expected:** the teacher sees both students. Each student sees only themselves (and
   the teacher, if the teacher shares).
5. A student under 18 tries to share. **Expected:** refused.
6. The student's parent opens **Family** and allows the teacher to see them. The student
   shares again. **Expected:** it works.
7. The parent takes it back. **Expected:** the teacher stops seeing the student.

Accounts under 18 are closed by default. For steps 5 to 7, an admin must first lower the
minimum registration age for the student's region. The rules are in
[this guide](../../learning/services/location/14-teacher-sees-a-class.md).

## 2. Every feature and its status

**Built** means the code is merged and its automated tests pass. It does not mean that a
person has checked it by hand. That is what part 1 is for. **Partly** means that something
is missing, and part 3 says what.

| Area | Stories | What we have | Status |
|---|---|---|---|
| Sign-in | US-001, 006 | Email code, date of birth, minimum age, same account on web and phone | Built |
| Teens and parents | US-002, 003, 009, 010 | A parent approves the account and each circle, and has a family page | Built |
| Turning 18, changing a parent | US-007, 012 | Parent access ends on the 18th birthday. A link can be removed. A "you are now 18" inbox notice is built on a branch and awaits merge | Partly |
| Students and teachers | US-004, 005, 011, 019 | An admin marks a teacher. The teacher makes a class from student emails and sees who joined | Partly |
| Account | US-008 | Download my data, delete my account | Built |
| Circles | US-013 to 018 | Create, invite by link, accept, decline, remove, transfer, leave | Partly (invites) |
| Location | US-020 to 024 | Timed live sharing, one-time pin, map, stop, arrival alert, teacher view | Built, needs phone test |
| Photos | US-025 to 028 | Upload, small previews, folders, cover, download, delete, report | Built |
| Expenses | US-029 to 035 | Equal, amount and percentage splits, balances, fewer payments, settle up, edit, delete, parent payment, teacher split, reminders | Built |
| Calls | US-036 to 039 | Group and one-to-one, voice and video, ringing, decline, mute, leave, reconnect | Partly (phone ringing) |
| Events | US-040 to 044 | Create, reply, reminders, notify everyone, call the group, recommended places | Partly (edit, cancel) |
| Polls | US-045 to 047 | Create, vote, close, make an event from the winner | Built |
| Notifications | US-048 | Inbox, browser notices, choices for what to receive on the web | Partly |
| Report and block | US-049 | Report a circle, a person or a photo, block and unblock | Built |
| Admin site | US-050 to 058 | Sign-in with a second code, rules, users, circles, reports, teachers, places, regions, organizations, call limits, history | Partly |

## 3. Features still to build

Do not promise these in the demo. If somebody asks, say "that is planned next".
**Planned owner** comes from our approved decisions and the full plan. Please
confirm that you are taking the task before you start.

The proposed steps for each one are in the [build plan](after-demo-build-plan.md).

### Small gaps in the main features

| Task | What works today | What is missing | Planned owner |
|---|---|---|---|
| Edit or cancel an event (CU-058) | Create, reply and reminders | There is no way to change or cancel an event. Our [approved decisions](approved-demo-decisions.md) say **not to start this** before the demo | Niviya |
| Photo removal in the admin history (CU-032) | An admin can remove a reported photo | The removal does not show on the Audit page, the report stays open until the admin closes it, and the admin cannot see the photo | Mohan |

### Bigger features

| Task | What works today | What is missing | Planned owner |
|---|---|---|---|
| Phone push notices (CU-124, CU-138) | Browser notices, and the inbox on phones | A Firebase project, the push code and a new Android build | Niviya |
| Ringing on phones (CU-121) | The phone shows the call and vibrates while the app is open | Ringtone sound, and calls while the app is closed or the screen is locked | Niviya |
| Invitation emails (CU-140) | You can copy the invite link and send it yourself | CircleUp does not send the email | Pavi |
| Phone number invites (CU-140) | The server can store an invite for a phone number | Nobody can verify a phone number, so the invited person cannot be matched. Real SMS costs money | Pavi |
| Open an invite in the phone app (CU-124) | Paste the link into the app | Tapping the link does not open the app | Niviya |
| Start the new notices worker (CU-076) | It runs in the app on our computers | When hosting is set up, also start `activity-worker` there | Ishwarya |
| Notification choices (CU-077) | A member can see and change them on the web and on the phone | A check on a real phone, and a parent lock for teens. First decide which settings a parent may lock | Niviya |
| Circles in an organization (US-056) | An admin can name organizations and give them rules | No screen to put a circle in an organization, and no student list in the admin site | Niviya |
| Admin dashboard (CU-091) | The history of admin actions | The page with totals is built on branch `feat/admin-dashboard`. It still needs review, merge and a check in a real browser | Niviya |
| Rule history (CU-087) | History and undo for all rules. Expense, event and call rules are built on branch `feat/policy-history` | Review and merge that branch | Niviya |
| Student accounts and turning 18 (US-004, 007, 012) | Email invites from a class list. Adult rules apply on the 18th birthday | Check these stories against the plan. The "you are now 18" message is built on branch `feat/turning-18-notice` and awaits merge. There is no way to swap one parent for another in one step | Nandha |
| iPhone app (CU-110) | The code is shared with Android | Never built or tested | Mohan |

### Checks after the demo

| Task | Who |
|---|---|
| Test with a screen reader and with the keyboard only (CU-107) | Niviya |
| Run the acceptance scripts UAT-01 to UAT-15 and record the results (CU-092) | Niviya |
| Check two moderate security warnings in outside packages (`pnpm audit --prod`) | Nandha (suggested) |
| Update the statuses in the full plan | Everyone, own tasks |
| Remove the test certificate from the phones used for testing | Mohan, Pavi |

## 4. Hosting and operations (DevOps)

Planned owner: **Ishwarya**. The full plan shows all of these as **on hold**. Today the app
runs only on our own computers. Ishwarya, please correct this table if something is
already done. Start with the [DevOps handoff](../../gateway/DEVOPS.md).

| Order | Task | Code | Why we need it |
|---|---|---|---|
| 1 | Choose hosting and create the servers and network | CU-003 | Everything below depends on it |
| 2 | Shared test environment | CU-005 | The team can test the same version |
| 3 | Web address and HTTPS certificates | CU-130 | Browsers need HTTPS for location, camera and notices |
| 4 | Secrets, service certificates and sign-in keys | CU-011 | Services must trust each other safely |
| 5 | API gateway in every environment | CU-139 | It is the single entry point for the apps |
| 6 | Deploy the services and run the database updates | CU-006 | Puts the server online |
| 7 | Private photo storage | CU-007 | Photos need a safe permanent place |
| 8 | Call server that works on mobile networks (LiveKit and TURN) | CU-010 | Calls often fail behind strict networks without it |
| 9 | Host the web and admin sites, and share the phone builds | CU-008 | People can open the app |
| 10 | Real email provider and sender address | CU-131 | Sign-in codes and invitations |
| 11 | Phone push account and keys | CU-133 | Phone notices and ringing |
| 12 | Admin accounts with a second sign-in code | CU-018 | Protects the admin site |
| 13 | Logs, monitoring and dashboards | CU-012 | We see problems before users do |
| 14 | Backups and one timed restore | CU-017 | Proves that we can recover the data |
| 15 | Security checks on packages, images and web addresses | CU-015 | Finds known weaknesses |
| 16 | Load test | CU-016 | Proves the numbers in part 5 |
| 17 | Keep test and production separate | CU-014 | A test cannot damage real data |
| 18 | Repository rules and automatic checks | CU-001, 002, 004 | Automatic checks already run on pull requests. Confirm the rest |
| 19 | Production release and demo support | CU-019 | The final step |
| 20 | Apple Developer account | CU-132 | Only for the iPhone app. It costs money |

## 5. Results we must prove

The project brief sets these targets. We have **no recorded proof** for them yet, except
three photo timings from one computer. For each one, save the numbers, the date and the
device in [evidence](../evidence/).

| Target | How to prove it | Suggested owner |
|---|---|---|
| An invite or a new member appears in under 2 seconds | Two devices, 20 tries | Pavi |
| A location update appears in under 3 seconds, 95 times out of 100 | Two phones on mobile data | Pavi |
| A call connects in under 5 seconds | Two devices, 20 calls | Nandha |
| Clear sound with at least 8 people in one call | 8 real devices for 10 minutes | Everyone |
| A 10 MB photo is shared in under 5 seconds on 4G | A phone on 4G. The three computer timings were about 5.3 seconds, slightly **over** the target | Mohan |
| Expense totals are always exact | Automated tests exist. Add their results to the evidence | Mohan |
| Rules are checked on the server, not only in the app | Automated tests exist. Add their results to the evidence | Nandha |
| 5,000 people online and 500 calls at the same time | Load test on real servers, after hosting is ready | Ishwarya |
| An admin rule change works without a new release | Change a rule during the demo and show the effect | Niviya |
| One person on web and one on a phone finish the full journey together | Show it live in the demo | Everyone |

## 6. Documents to finish

| Document | What we have | What is missing | Suggested owner |
|---|---|---|---|
| Requirements and user stories | [Requirements](../01-requirements.md), [use cases](../02-use-cases.md), [story evidence](../07-story-evidence.md) | Hand-test results: 49 of 58 stories are "not run" | Niviya |
| List of rules | [Rules](../08-rules.md) | A team check that it is complete | Niviya |
| Architecture | [Architecture](../03-architecture.md), [decisions](../09-decisions.md) | A team check of the reasons given | Nandha |
| Security threat list | [Threats](../10-threats.md) | Fix or accept the open points | Nandha |
| Security test report | Nothing | Results of the security checks | Nandha, Ishwarya |
| Load test report | Nothing | Results of the load test | Ishwarya |
| Operations guide | [Release and recovery](../../.github/RELEASE.md) | What to do when a service, database or call server fails. Include the restore result | Ishwarya |
| Demo script and handbook | [Demo handbook](../../learning/demo/README.md), [demo script](../../learning/demo/10-demo-script.md) | A rehearsal | Niviya |

## 7. Decisions we need

| Decision | Why it matters |
|---|---|
| Where do we host the app, and who pays if the free plan is too small? | Blocks most of part 4 |
| Do we pay for an Apple Developer account (US$99 a year)? | Without it we cannot share an iPhone app |
| Do we pay for SMS? | Without it, phone number invites cannot be finished |
| Who creates the Firebase project? | Blocks phone push and ringing on a closed phone |
| Which 4G network and phone do we use for the photo target? | The speed test needs an agreed setup |

## Start the app on your computer

You need Node 24, pnpm and Docker running.

```text
git checkout release
git pull
pnpm install
pnpm local:up       (wait for LOCAL_APP_READY)
```

| Page | Address |
|---|---|
| Dashboard, with sign-in codes and the admin code | http://localhost:5175 |
| Member app | http://localhost:5173 |
| Admin site | http://localhost:5174 |

Demo accounts: `nandha.demo@example.test` (also admin), `pavi.demo@example.test` and
`mohan.demo@example.test`. Enter the email in the member app, then read the code on the
dashboard. Stop the app with `pnpm local:down`.

## Found a bug?

Write down these five things and send them to the person in the table:

1. What you did, step by step
2. What you expected
3. What happened
4. Browser or phone model
5. A screenshot, without codes, passwords or real people's data

| Area | Send to |
|---|---|
| Sign-in, calls, blocking, delete account | Nandha |
| Circles, location, map, arrival alerts, teacher feature | Pavi |
| Phone app, photos, expenses | Mohan |
| Events, polls, notifications, admin site | Niviya |

Fix a bug on a new branch and open the pull request to `release`, not `main`. Never put
keys, passwords or codes in Git, chat or this file.
