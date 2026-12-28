# 11. Rehearsal for two presenters

Previous: [Demo script](10-demo-script.md) · [Index](README.md)

For Pavi and Niviya on 28 December. It uses the same screens as the demo script, split between
two people. Words in **bold** are the labels on screen. Browsers only: no phone step is included,
because physical-device testing is assigned to the lead. Use synthetic accounts, photos and positions only.

## Start (10 minutes before)

This starts the instance that already holds the demo accounts. Run it in PowerShell from
`.worktrees\pavi-demo-acceptance-20261227`, with Docker Desktop and Node 24 ready.
Stop it first if it was started the day before, because its certificates last one day.

```powershell
pnpm local:down
git fetch origin
git switch --detach origin/release
pnpm install
$env:CIRCLEUP_LOCAL_PROJECT_NAME = 'circleup-pavi-demo-20261227'
$env:CIRCLEUP_LOCAL_PORT_OFFSET = '23000'
pnpm local:up
```

Wait for `LOCAL_APP_READY`. Member app http://localhost:28173, admin http://localhost:28174,
codes http://localhost:28175.

## Windows

| Window | Who drives | Account |
| --- | --- | --- |
| 1 | Pavi | `pavi.demo@example.test` |
| 2 | Niviya | `niviya.demo@example.test` |
| 3 | Niviya | `mohan.demo@example.test` (the third member) |
| 4 | Pavi | admin: `nandha.demo@example.test` |

Use four separate browser profiles. One email can ask for a code once every 60 seconds.
Click through sign-in and open one circle before the audience arrives.

## Steps (about 20 minutes)

| # | Who | What to do | Expected |
| --- | --- | --- | --- |
| 1 | Both | Sign in: **Email** → **Request code** → **Verification code** → **Verify and sign in** | "Signed in" and the menu |
| 2 | Pavi | **My circles** → **Group name** → **Create group**. Invite Niviya, then Mohan: type the email → **Create invitation** → copy the link. Each pastes it → **Accept** | The circle becomes active at 3 members. Keep it open for 30 seconds before calling |
| 3 | Pavi | **Share my real location** → **Confirm real location sharing**. Niviya opens the same circle. Then **Stop sharing** | A marker appears, then disappears. Keep both windows visible |
| 4 | Niviya | **Memories** → **Choose group** → **Choose photo** → **Upload photo** → **View photo**. Then **New folder** → **Folder name** → **Create folder**, **Move photo** → **Destination folder** → **Save destination**, **Set as folder cover** | "Processing", then "Ready". The folder shows the cover |
| 5 | Pavi | **Download photo**. Upload a second, throwaway photo and **Delete photo** → **Delete photo** | A file downloads. The throwaway photo goes |
| 6 | Niviya | **Add expense**: **Description**, **Total (INR)** 30, **equal** → **Save expense**. Add one with **fixed** (5, 10, 15) and one with **percent** (20, 30, 50) | Shares add up to each total |
| 7 | Niviya | On a small extra expense: **Edit · …** → **Save changes**, then **Delete · …** → **Confirm delete** | Balances change back |
| 8 | Pavi | **Refresh expenses** → **Pay · Niviya** → **Payment (INR)** → **Record payment**. Niviya: **Confirm receipt** | The balance changes only after Niviya confirms |
| 9 | Pavi | **New event** → **Recommended places** → pick one → **Create event**. Niviya answers. Press **Back to events** | The event keeps the place. The reply count changes |
| 10 | Niviya | **New poll** → two options → **Create poll**. Vote. **Close poll** → **Confirm close** → **Create event from winner** | A winner, then a new event |
| 11 | Both | Real microphones. Pavi: **Start audio call**. Niviya: **Answer**. **Mute microphone**, **Unmute microphone**. **Leave call**, then **Join**. **End for everyone** | Both hear each other |
| 12 | Both | Under **Call one person** choose the other → **Video call** → **Answer** → **Turn camera off** → **Hang up**. Repeat once and press **Decline** | Video shows. Decline stops the ringing |
| 13 | Niviya | **Notifications** → **Load inbox** | Photo and expense notices |
| 14 | Pavi | Admin: **Calls** → **Load policy** → note **call Max Participants** → `2` → reason → **Save policy**. Start a new call; the third person presses **Join**. Put the old number back | "This call is full." No restart was needed |
| 15 | Niviya | **Report photo** → reason → **Send report**. Pavi, admin **Reports**: **Show photo** → **Remove photo** → reason → **Confirm remove** → wait 2 seconds → **Refresh**. Then **Audit** → **Load audit history** | The photo leaves the album and the report leaves the open list (it closes by itself). The history shows `photo.previewed` and `photo.removed` |

**Invitation limits:** one address gets at most 5 invitation emails in 24 hours, and one circle sends at most 20 (the link still works). Invited people can also accept under **Invitations for you**.

## If something fails

- No **Answer** bar: press **Join** in the **Calls** section.
- A list looks old: press its **Refresh** button.
- The first request after starting fails: try it once more.
- Admin signed out: sign in again. An admin session is short.

## Do not show

- **Teacher and student location.** It stays out until school-governance approval and authorization
  are confirmed. See Pavi's [task notes](../../docs%20v2/team-tasks/pavi.md).
- Phone features and real emails, unless the lead has tested them today.
