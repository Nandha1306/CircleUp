# 10. Demo script

Previous: [Terms](09-terms.md) · [Index](README.md) · Next: [Two presenters](11-rehearsal-two-presenters.md)

Rehearse this twice, word for word. Words in **bold** are the labels on screen.

> **Browser-only acceptance:** two fresh four-account automated Chrome rehearsals
> passed on 27 Dec (R2 and R3, 16 rows each). The existing teacher class privacy
> walkthrough passed in both. This is synthetic browser evidence, not Android,
> physical-device, speaker or microphone acceptance. The Android precheck found
> no attached device; phone tasks remain blocked. See the
> [27 Dec evidence record](<../../docs v2/evidence/pavi/pavi-demo-acceptance-2026-12-27.md>).

Presenter names are suggestions until the team agrees.

## Before you start

| Check | How |
| --- | --- |
| Restart the app (certificates last one day) | `pnpm local:down`, then `pnpm local:up`, and wait for `LOCAL_APP_READY` |
| Open the dashboard | http://localhost:5175. It shows email codes (**Read local email code**) and the admin authenticator code |
| Three separate member windows | http://localhost:5173 in three different browsers or browser profiles. Tabs in one profile share one sign-in |
| Admin window | http://localhost:5174 in a fourth profile |
| Demo accounts | `nandha.demo@example.test` (also the admin), `pavi.demo@example.test`, `mohan.demo@example.test` |
| Fourth person (Niviya) | `niviya.demo@example.test`, a new account made in step 1 |
| A photo on the computer | JPEG, PNG or WebP, smaller than 9 MB (the limit is 10,000,000 bytes) |
| Phone (extra) | Build and connect it with the [Android guide](../mobile/08-android-device-build.md#phone-connection-and-gateway). If it fails, use browsers only |

**Member sign-in:** type **Email** → **Request code** → read the code on the dashboard → **Verification code** → **Verify and sign in**. A new account also needs **Display name**, **Date of birth (YYYY-MM-DD)** and **Country code** (`IN`).

**Admin sign-in:** **Email** → **Request email code** → **Verify** → type the authenticator code from the dashboard → **Verify**.

**Learned in the 27 December runs:**

- One email can request a code about once every 60 seconds. `nandha.demo@example.test` is both a member and the admin, so sign in to one, wait a minute, then sign in to the other.
- After a circle becomes active, wait 30 seconds before the first call. The app looks for new circles every 30 seconds, so the **Answer** bar can miss an earlier call. **Join** in the **Calls** section works at once.
- End calls with **End for everyone** or **Hang up**. If a browser is closed instead, the circle can stay busy for about a minute.
- To show browser notices, press **Turn on notifications in this browser** a few minutes early. The first time can take more than 30 seconds.

## The demo

| # | Presenter | What to click | What the audience sees | If it fails |
| --- | --- | --- | --- | --- |
| 1 | Nandha, Niviya | Sign in on the web. Niviya creates her account. Sign in on the phone too | "Signed in · email" and the menu | Request a new code. Check the email spelling. Skip the phone |
| 2 | Nandha | **My circles** → **Group name** → **Create group**. For Pavi, then Mohan, then Niviya: type the email → **Create invitation** → copy **Invitation link or token**. Each of them pastes it into the same field → **Accept** | Members join. At 3 members the circle becomes active and more features appear | The invited email must match the signed-in email. Press **Refresh**. Or use the ready-made circle **CircleUp demo** (no Niviya) |
| 3 | Pavi | Open the circle → **Share my real location** → **Confirm real location sharing** → allow in the browser. Another window opens the same circle. Then **Stop sharing** | A blue marker on the other person's map, then it disappears | Allow location in the browser settings. Sharing stops by itself after 120 seconds or if the tab is hidden, so keep both windows visible side by side |
| 4 | Mohan | **Memories** → **Choose group** → **Choose photo** → **Upload photo**. Then **View photo** | "Processing", then "Ready" for everyone | **Retry upload**, or use a smaller JPEG |
| 5 | Niviya | Open the circle. Under **Add expense**: **Description**, **Total (INR)**, **Save expense**. Nandha: **Refresh expenses** → **Pay · Niviya** → **Payment (INR)** → **Record payment**. Niviya: **Refresh expenses** → **Confirm receipt** | Balances and suggested payments; the balance changes only after the receiver confirms | Press **Refresh expenses**. Say: CircleUp records payments, it moves no money |
| 6 | Pavi | **New poll** → **Question**, two options, **Closing date**, **Closing time** → **Create poll**. Others press **Vote for …**. Pavi: **Close poll** → **Confirm close** → **Create event from winner** → **Event date**, **Event time** → **Create event** | Vote counts, a winner, then an event under **Events** | A tie gives no winner: give one option more votes. **Refresh results** or **Refresh events** |
| 7 | Mohan | Open the event → **Start audio call**. Others press **Answer** in the bar at the top. Mohan finishes with **End for everyone** | Ringing bar, then people in the call | Allow the microphone, **Turn on sound**, or **Join** in the **Calls** section |
| 8 | Nandha | Admin: **Calls** → **Scope** global → **Load policy** → note the old value of **call Max Participants** → set `2` → **Reason for change** → **Save policy**. Then start a **new** call with **Start audio call**. A second person answers, a third presses **Join** | The third person reads "This call is full. Try again when someone leaves." | **Reload and discard edits**, then save again. The limit applies only to calls started after saving |
| 9 | Nandha, Mohan, Pavi, Niviya | Teacher steps below. **Only if the teacher test (part 1, item 4 of the pending list) passed**. See [the teacher steps](#teacher-parent-and-student) | Teacher sees students; an under-18 student needs a parent | Skip it and explain it in words |

**Invitation limits:** one address gets at most 5 invitation emails in 24 hours, and one circle sends at most 20 (the link still works). Invited people can also accept under **Invitations for you**.

After step 8, put **call Max Participants** back to the old value. One-to-one calls (**Call one person**) always allow 2, whatever the setting says.

**Inbox notices:** after steps 4 and 5, the others open **Notifications** and see the notice. Not yet tried by hand.

## Teacher, parent and student

Rehearse this before the demo. Show it only if it works.

**Setup:** the default minimum ages are 18. Without this, the teen cannot sign up or join. In the admin site, for **Scope** global: **Identity** → **Load policy** → **registration Age Min** `13` → **Save policy**. Then **Groups** → **Load policy** → **join Age Min** `13` → **Save policy**. Put both back to `18` afterwards.

| Who plays | Account |
| --- | --- |
| Teacher (Mohan) | `mohan.demo@example.test` |
| Adult student (Niviya) | `niviya.demo@example.test` |
| Parent (Pavi) | `pavi.demo@example.test` |
| Teen | `teen.demo@example.test`, new account, birth date that makes them 15 |

| # | Presenter | What to click | What the audience sees |
| --- | --- | --- | --- |
| 1 | Nandha | Admin: **Teachers** → Mohan's email → **Make teacher** | "Teacher access granted." |
| 2 | Teen, Pavi | Teen signs up → **Parent email** (Pavi's) → **Save parent request**. Pavi: **Family** → **I agree to this consent statement** → **Accept request**. Teen: **Check approval** | The teen's account opens only after the parent agrees |
| 3 | Mohan | **My circles** → **Roster title**, **Roster emails (comma separated)** (Niviya and the teen) → **Preview roster** → **Confirm roster group**. Copy each link | A class with one private link per student |
| 4 | Niviya, teen, Pavi | Each student pastes their link → **Accept**. Pavi: **Family** → **Approve … for …** | The teen waits for the parent, then joins |
| 5 | Teen | **Share my real location** → **Confirm real location sharing** | Refused: no parent permission for location yet |
| 6 | Pavi, then teen | **Family** → **Let the teacher of … see … when they share**. Teen shares again | Mohan sees the teen. Niviya does not |
| 7 | Pavi | **Stop the teacher of … seeing …** | The teacher stops seeing the teen |

If something fails, check [the teacher lesson](../services/location/14-teacher-sees-a-class.md), then skip step 9.
