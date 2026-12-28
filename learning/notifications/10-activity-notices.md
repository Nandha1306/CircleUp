# 10. Expense, payment and photo notices

[Previous lesson](09-browser-push.md) | [Index](README.md) | [Next lesson](11-settings.md)

Expenses and Media already wrote events. Now Notifications reads them and fills the inbox.

## Before and after

| Event | Before | Now |
|---|---|---|
| `expense.created` | Nobody was told | Circle members, except the person who added it |
| `settlement.confirmed` | Nobody was told | Only the person who paid |
| `photo.ready` | Nobody was told | Circle members, except the uploader |

```text
Expenses / Media -> outbox table -> Valkey stream -> activity consumer -> inbox row
                                                          |
                                                          +-> Groups: who is in the circle?
```

A **stream** is a list of messages in Valkey. A **consumer group** is a named bookmark on that
list: each group remembers which messages it has finished. Ours is `notifications-activity-v1`,
so Realtime and payment reminders keep their own bookmarks.

## 1. New optional fields

The event contract ([valkey-events.schema.json](../../docs%20v2/valkey-events.schema.json))
lists every field an event may carry, and refuses any other field. It now also allows
`actorId` (who did it) and, for payments, `payerId` (who paid).

```ts
// services/expenses/src/settlements.ts
data: { groupId, settlementId, actorId, payerId: confirmed.from_user_id },
```

`{ actorId }` is TypeScript shorthand for `{ actorId: actorId }`.

```ts
// services/media/src/image-worker.ts
data: {
  groupId: row.group_id,
  photoId: row.id,
  // Only a ready photo is announced, and never to the person who uploaded it.
  ...(processed ? { actorId: row.uploader_id } : {}),
},
```

`...( )` copies the fields of one object into another. The same code also makes
`photo.rejected`, which must not get `actorId`, so in that case it copies nothing.

The fields are **optional**: events already waiting in the stream do not have them and are
still valid.

## 2. From event to notice

[activity.ts](../../services/notifications/src/activity.ts) first checks the event against the
contract and the producer. A `photo.ready` that claims to come from Expenses is refused.

```ts
const { groupId, actorId, payerId } = event.data;
const payment = event.type === 'settlement.confirmed';
// Events written before these fields existed get no notice and are not retried.
if (!actorId || (payment && !payerId)) return 0;

// Groups already leaves out anyone who blocked the actor or has left the circle.
const members = await currentMembers(groupId, actorId);
const audience = [...new Set(members)].filter(id => (payment ? id === payerId : id !== actorId));
```

- `const { groupId, actorId } = event.data` takes those fields out of an object.
- `payment ? a : b` means "if this is a payment use a, otherwise b".
- `return 0` is a normal finish, so the message is acknowledged and never read again.

Example: Asha adds an expense in a circle with Asha, Ben and Chitra. Chitra blocked Asha.
Groups returns Asha and Ben. The filter removes Asha. Only Ben gets a notice.

## 3. One statement saves everything

```sql
INSERT INTO notifications(event_id,user_id,kind,title,group_id)
SELECT $1::uuid,a.user_id,$2::text,$3,$4::uuid FROM unnest($5::uuid[]) AS a(user_id)
WHERE NOT EXISTS (
    SELECT 1 FROM notification_preferences p
    WHERE p.user_id=a.user_id AND $4::uuid=ANY(p.muted_group_ids))
  AND NOT ($2::text='photo.ready' AND EXISTS (
    SELECT 1 FROM notifications n
    WHERE n.user_id=a.user_id AND n.group_id=$4::uuid AND n.kind=$2::text AND NOT n.is_read))
ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING
```

- `$1` to `$5` are values sent separately from the SQL text, so they can never run as SQL.
- `::uuid` tells PostgreSQL the type of a value.
- `unnest` turns one list of member ids into one row per member.
- The first `NOT EXISTS` skips members who muted the circle.
- The photo rule skips a member who still has an unread photo notice for that circle, so
  twenty uploads make one notice.
- `ON CONFLICT ... DO NOTHING`: the same event delivered twice adds nothing. That is why no
  new table is needed.

The titles contain no amount, name or photo, because a notice can appear on a locked screen.
Browser push ([lesson 09](09-browser-push.md)) picks up the new rows by itself.

## 4. Acknowledge only after saving

```ts
try {
  added += await receiveActivity(JSON.parse(entry.body), this.source, this.currentMembers);
  await this.stream.ack(entry.id);
} catch {
  failed = true;
}
```

If Groups or the database is down, `ack` is skipped. The message stays **pending** and is
claimed again after one minute. A broken message does not stop the others in the same batch.

The order matters: acknowledging first and then crashing would lose the notice.

## 5. Running it

There is one consumer per stream. In the local app, [app.mts](../../scripts/local/app.mts)
runs both. Media writes to Valkey database 3 there, so its address ends in `/3`.

Deployed, run one process:

```bash
pnpm notifications:activity
```

It needs `DATABASE_URL`, `EVENTS_VALKEY_URL`, `GROUPS_MEMBERSHIP_ADDRESS` and
`GROUPS_MEMBERSHIP_TLS_DIR`. If Media uses a different Valkey, also set `MEDIA_VALKEY_URL`.
The image contains `activity-worker.mjs`.

**Deployment order:** first give every service the new contract file (Realtime and the
payment reminder worker read these streams too), then deploy the services that send the new
fields. An older reader refuses an unknown field. To undo the feature, stop the worker but
keep the optional fields in the contract.

## Limits

- Two copies of the worker handling the same circle at the same moment could create two
  unread photo notices. If you run more than one copy, lock per circle.
- The first start reads the events still in the stream. Old ones have no `actorId` and are
  skipped.

## Test it

```bash
CU059_TEST_URL=postgres://USER:PASSWORD@127.0.0.1:5432/DB \
ACTIVITY_TEST_VALKEY_URL=redis://127.0.0.1:6379/6 \
pnpm exec vitest run tests/activity-notices-db.test.ts
```

Expected: 8 tests pass. Use a throwaway Valkey database, because the test deletes the
`expenses.events` stream. Without the variables the tests are skipped.

**Nothing appears?** Check that the member did not mute the circle, and for photos that
there is no unread photo notice already.

## Exercise and interview question

Add a notice for `photo.rejected` that goes only to the uploader. Which two lists in
`activity.ts` and which field in the image worker must change?

**Why is delivering a message twice safe here?** The table allows one row for each event and
member, so the second attempt inserts nothing.

Next: [12. Phone push and invitation links](12-phone-push-and-links.md).
