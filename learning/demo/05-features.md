# 5. Features

Previous: [gRPC and events](04-grpc-and-events.md) · [Index](README.md) · Next: [Question practice](06-questions.md)

Learn your own feature line by line. For the others, learn the flow and the "why" points.

## Groups

**Flow:** the owner creates a group → sends an invite → the person accepts → age and seat checks → they become a member.

**Database rules** in [001_group_foundation.sql](../../services/groups/migrations/001_group_foundation.sql):

```sql
CREATE UNIQUE INDEX idx_groups_active_owner
    ON memberships(group_id)
    WHERE role = 'owner' AND status = 'active';
```

A group can have at most one active owner. Even buggy code cannot break this, because the database enforces it.

**Invites** in [actions.ts:169](../../services/groups/src/actions.ts#L169-L183):

- The token is 32 random bytes, and only its hash is stored. A leaked database does not give usable links.
- The link is `/join#token`. Browsers do not send the part after `#` to the server, so it stays out of server logs.
- An email invite works only for that email. Invites expire after 24 hours and can be answered once.

**Accepting** runs in one transaction: lock the group → lock the invite → check age with Identity → check seats → add the member → mark the invite used. If any step fails, nothing is saved.

**`membership_revision`** increases on every membership change, so other services can tell old information from new.

**Features need enough members:** a group must reach `groupMin` (3 in the default policy) before location, calls and the other group features open.

## Location

**Flow:** start a share for a chosen time → the phone sends points → group members see the latest → it stops or expires.

Code: [location/routes.ts](../../services/location/src/routes.ts).

| Rule | Reason |
| --- | --- |
| Only the latest point is kept | We are not building a movement history |
| A point expires after 60 seconds, or when the share ends | A stale point must not look live |
| `sequence` must increase | A late old point cannot replace a newer one |
| Stop works without asking Groups | You can always stop sharing, even during an outage |
| Leaving the group removes shares and pins | Former members disappear from the map |

The key line:

```ts
if (sequence > Number(row.seq)) {
```

The phone sends point 5 and then 6, but 6 arrives first. When 5 arrives, 5 is not greater than 6, so it is ignored.

`clock_timestamp()` is the real current time. `now()` stays fixed at the start of the transaction, which could be wrong after waiting for a lock.

## Photos

**Flow:** reserve space → upload bytes → complete → a worker makes safe versions → it appears in the album.

| Step | Code | Why |
| --- | --- | --- |
| Reserve | [reservations.ts:60](../../services/media/src/reservations.ts#L60-L180) | Two uploads cannot both take the last free space |
| Upload | [uploads.ts:83](../../services/media/src/uploads.ts#L83-L125) | Checks real size and type, not what the client claimed |
| Complete | [uploads.ts:128](../../services/media/src/uploads.ts#L128-L223) | Returns 202 and queues `photo.submitted` |
| Process | [image-processing.ts](../../services/media/src/image-processing.ts) | Creates a clean image and a thumbnail |

The storage check happens inside the update:

```sql
UPDATE media.albums SET reserved_bytes = reserved_bytes + $2
WHERE group_id = $1 AND used_bytes + reserved_bytes + $2 <= $3
```

If there is not enough space, no row changes and the user gets `QUOTA_EXCEEDED`.

Processing in one line:

```ts
await input().rotate().webp({ quality: 85 }).timeout({ seconds: 5 })
```

- `rotate()` turns the photo the right way up.
- `webp` creates a new, smaller file. Hidden data such as GPS location is not copied, and harmful bytes hidden in the original do not survive.
- The 40-million-pixel limit blocks a small file that expands to a huge image (a **decompression bomb**).

**Why a separate worker?** Processing is slow, and the user should not wait. If the worker crashes, the message is tried again.

**File type:** `imageType(bytes)` checks the file's first bytes. Renaming `virus.exe` to `photo.png` does not work.

**Folders and covers** in [folders.ts](../../services/media/src/folders.ts): the group owner can create, rename and delete folders and choose a cover photo. Deleting a folder keeps its photos in the album.

**Deleting a photo** in [deletions.ts](../../services/media/src/deletions.ts): the photo is marked deleted, its storage space is given back and an event is queued in one transaction. A later clean-up removes the files.

## Expenses

**Flow:** add an expense → it is split → balances are calculated → payments are suggested → the receiver confirms a payment.

**Money is never a decimal.** `0.1 + 0.2` in JavaScript is `0.30000000000000004`. We store the smallest unit, so ₹100 is `10000` paise, and calculate with `BigInt`.

**Splitting** in [split.ts:117](../../services/expenses/src/split.ts#L117-L147). ₹100 between three people:

```text
10000 / 3 = 3333 each, total 9999, 1 paisa left
The first person in a fixed order gets it: 3334 + 3333 + 3333 = 10000
```

- `numerator / divisor` with BigInt drops the fraction, and `%` gives the remainder.
- Leftover units go to the largest remainder first, then by user ID. The same input always gives the same result.
- Percentages use **basis points**: 10000 means 100%, so 33.33% is 3333 with no decimals.

**Balances** in [balances.ts:96](../../services/expenses/src/balances.ts#L96-L141):

```ts
add(payer, total);
add(user, -part);
```

A pays ₹300 for A, B and C: A is +300 − 100 = **+200**, B is **−100** and C is **−100**. The sum is always zero. Balances are calculated from the records each time, so no stored total can become wrong.

**Suggested payments** match a person who owes with a person who is owed, pay the smaller amount, and move on. This needs at most (people − 1) payments. It is a simple greedy method and does not always find the smallest possible number.

**Settlements:** the payer records a payment as `pending`. Only the receiver can confirm it (`row.to_user_id !== actorId` returns 403). Only confirmed payments change balances. The app records payments; it does not move money.

**`REPEATABLE READ`** makes all queries in one balance calculation see the same moment, so an expense added halfway through cannot give a wrong result.

## Events

**Flow:** create an event → members answer yes, no or maybe → counts update → a member can start a call for it.

Code: [repository.ts](../../services/events/src/repository.ts) and [routes.ts](../../services/events/src/routes.ts). Screens: [web](../../apps/web/features/GroupEvents.tsx) and [mobile](../../apps/mobile/features/GroupEvents.tsx), which share [events-ui](../../packages/events-ui/api.ts).

- The time is stored in UTC together with the time zone name. Everyone sees the right local time.
- `count(r.user_id) FILTER (WHERE r.choice = 'yes')` counts each answer in one query.
- `ON CONFLICT (event_id,user_id) DO UPDATE` means changing your answer replaces the old one, so nobody is counted twice.

**Starting a call** in [routes.ts:137](../../services/events/src/routes.ts#L137-L161): check the member → check the event is in this group → call Calls over gRPC. Calls checks the caller's certificate and asks Groups about the member again.

## Calls

**Flow:** start → everyone's app rings → join → LiveKit carries audio and video → leave or end.

**Our service never carries media.** It decides who may join. LiveKit is an **SFU** (selective forwarding unit): each person sends one stream to the server, and the server forwards it to the others. Without it, each person would send a copy to everyone.

**One live call per group** in [001_calls.sql](../../services/calls/migrations/001_calls.sql):

```sql
CREATE UNIQUE INDEX calls_one_live_per_group ON calls(group_id) WHERE status <> 'ended';
```

**Starting** in [calls.ts:232](../../services/calls/src/calls.ts#L231-L304): check the retry key → check policy → lock the group → insert the call → queue `call.ringing` → create the LiveKit room → commit. If LiveKit fails, everything rolls back, so nobody's phone rings for a call without a room.

**Joining** in [calls.ts:319](../../services/calls/src/calls.ts#L318-L372): lock the call → check it is live and not full → save the participant → commit → create the token. The token is made last, so everyone holding one is already recorded.

**The join token** in [livekit.ts:190](../../services/calls/src/livekit.ts#L189-L204):

```ts
{ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: false }
```

It allows one user into one room, may send and receive audio and video, and expires after 60 seconds. The 60 seconds is the time to **connect**; an ongoing call is not cut off.

**The sweeper** in [sweeper.ts](../../services/calls/src/sweeper.ts) runs every 5 seconds and cleans up:

- Nobody answered in 60 seconds, or the maximum length passed: end the call.
- Someone left the group: remove them.
- Everyone left: end the call and delete the room.
- Groups is down: keep people in. An outage is not proof that they left the group.

**Webhooks** in [livekit.ts:76](../../services/calls/src/livekit.ts#L75-L113) let LiveKit tell us at once that someone joined or left. The message is signed and includes a SHA-256 hash of the body, so a changed or fake message is refused. If a webhook is lost, the sweeper still fixes the state.

## Notifications

**Working in the app:** the inbox, notification preferences and browser notices. Notices come from a closed poll, **Notify everyone** on an event, event reminders, arrival alerts and payment reminders. New expenses, confirmed payments and new photos do not create a notice yet.

**Email:** sign-in codes go through Identity, and become real emails only when a [Brevo key is set](../notifications/08-brevo-email.md#real-emails-on-the-demo-computer).

**Built and tested, but not connected:** the Notifications email delivery worker below. The local app does not start it, so no invitation emails are sent.

**Delivery design:** an event arrives → save a delivery job → a worker sends the email → retry if it fails.

- [delivery.ts](../../services/notifications/src/delivery.ts) saves the event ID with `ON CONFLICT DO NOTHING`, so a repeated event does not send twice.
- Each email has a stable key such as `circleup:otp.requested:<id>`. The email provider can use it to ignore duplicates.
- Preferences are checked again just before sending, in case the user muted the group during a retry.
- After 3 attempts the job is marked failed.

## Web and mobile screens

- React draws the screen from **state**. When state changes, React updates the page.
- Shared code lives in `packages/`, for example [calls-ui](../../packages/calls-ui/Calls.tsx) and [expenses-ui](../../packages/expenses-ui/Expenses.tsx).
- Buttons being hidden is only for convenience. The server checks every permission again, because anyone can call the API without our screen.
