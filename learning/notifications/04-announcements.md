# 04. Group event announcements

Previous [03. Inbox clients](03-inbox-clients.md) / Next [Personal test](../../services/events/README.md#cu-059-personal-check)

## What happens when you press Send?

On the event screen, **Notify everyone** asks for confirmation. Cancel sends
nothing. **Send notification** sends only the notify action and a unique key.
If the reply is lost, **Try again** reuses that key. The server remembers it
and returns the saved answer instead of creating a second request.

HTTP 202 means the request is saved. An outbox is a table of work waiting
to be published. By storing the request and its outbox row in one transaction,
Events can recover if Valkey is offline. A worker forwards the saved message.
The recipient can check the actual result under **Notifications → Refresh inbox**.

The sender sees **Members notified. Your request is queued. Delivery is not
confirmed.** This acknowledges the saved request. Only other eligible members
receive inbox rows. All senders and all events in one group share five new
requests per rolling minute. The sixth returns HTTP 429. A retry with the
same key after acceptance is free.

Before CU-059, delivery handled individual invitations and OTPs. Now the
[Events outbox](../../services/events/src/outbox.ts) publishes one request to
`events.events`. The [Notifications consumer](../../services/notifications/src/announcements.ts)
uses the existing validator and a separate Valkey consumer group. Each group
has its own progress, so processing an announcement cannot acknowledge an OTP.

```ts
const members = await currentMembers(groupId);
```

The function arrives as a parameter. Its TypeScript return type
`Promise<string[]>` means it will eventually supply a list of user IDs.
`await` pauses this operation until Groups answers. The [local launcher](../../scripts/local/app.mts) shares the
[eligible-member client](../../services/notifications/src/eligible-members-grpc.ts)
with Polls. Groups authenticates the Notifications workload over mutual TLS
and checks its certificate against the RPC allowlist. The client requests
active members, including forming circles, and follows every page. Disabled
circles return no recipients. No owner token or recipient list travels in the event.

For [PR #112](https://github.com/Nandha1306/CircleUp/pull/112), compare a
seeded circle with a new one. The old lookup needed a demo owner session
registered for each circle. Newly created circles had no entry. Both directions
of **Notify everyone** (NF-01 and NF-02) and scheduled reminders (NF-03)
stalled at the same lookup. Now the circle ID is enough for the authorized
worker to ask Groups. Reminders also check the saved occurrence through
`canDeliverReminder` before delivery. Eligible organizers can receive reminders.

```sql
INSERT INTO announcement_receipts(envelope_id,group_id,event_id,occurrence_id)
VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING group_id
```

The dollar numbers stand for bound parameters. The [unique constraints](../../services/notifications/migrations/003_announcements.sql)
let only one delivery return a group. The inbox insert joins that result to
distinct current members. Events sets the announcement envelope's UUID
`subject` from the authenticated sender. The group remains in `data.groupId`.
If Ana sends, Ben is eligible and Cam muted the group, only Ben receives a row.
Older local messages with a group as subject cannot identify their sender.
The worker records their IDs in PostgreSQL quarantine before acknowledging them
without creating inbox items. An inactive member is absent from the
roster. Email and push settings apply to those channels. This path only writes
the inbox. Eligibility is a snapshot when Groups answers.

If a write fails, PostgreSQL rolls back the receipt and every inbox row
together. Valkey keeps the unacknowledged entry. After 60 seconds another
poll can reclaim it. If only the acknowledgement failed, the prior receipt
makes the next attempt a no-op. Try running the personal test and explaining
why a second click with a fresh key creates another occurrence.

## Edits and cancellations use the same path

Changing or cancelling an event sends `event.updated` or `event.cancelled` with the
same three ids. `receiveEventChange` passes them to the function above, so the
sender, blocked people and muted circles are left out in the same way. Only the
fixed title differs.

```ts
const titles = {
  'event.announce_requested': 'Group event announcement',
  'event.reminder_due': 'Group event reminder',
  'event.updated': 'Group event updated',
  'event.cancelled': 'Group event cancelled',
} as const;
```

`as const` tells TypeScript that these keys and texts never change. `keyof typeof titles`
then gives a type that accepts exactly those four names. The event's own title is not
here because it could appear on a locked screen. See
[Edit or cancel an event](../events/10-edit-cancel.md) for the sending side.

## When a queued request takes too long

An HTTP 202 means Events saved the request. The inbox worker still needs
permission to read the current circle roster. Check that the worker is running and that
Groups trusts its Notifications certificate. A successful empty response
means there are no recipients. An RPC error must propagate so Valkey can retry.

If the roster cannot be read, the worker leaves the message pending. Check
the Valkey pending count and the Notifications receipt before sending again.
One successful receipt can create several inbox rows, one per eligible
recipient. A second deliberate send creates its own receipt.

## Staging workers

Before this change the local launcher did both jobs. Starting only the
deployed HTTP servers left saved announcements waiting. Now run the
[two worker commands](../../services/notifications/README.md#staging-event-announcements).
The normal poll publisher reads a separate table.

In [the Events publisher](../../services/events/src/announcement-publisher.ts):

```ts
const claimed = await outbox.tick(async body => {
  await stream.publish(body);
  published++;
}, 'announcements');
```

The arrow function is passed to the existing outbox. It runs once per claimed
message. `await` waits for Valkey before counting a successful publication.
The outbox saves the retry time on failure. A mismatch between claimed and
published counts tells the common worker loop to log a retry. The optional
scope defaults to all rows for local development. Staging selects only
explicit announcement requests. No reminder scheduler is started.

In [Notifications](../../services/notifications/src/announcement-worker.ts):

```ts
(groupId, causedBy) => members.currentMembers(groupId, causedBy)
```

This passes the actor to Groups so a block can affect eligibility. For example,
a sender and one eligible peer can yield one inbox row. A failed roster lookup
leaves the entry pending. A lost acknowledgement can cause another read after
the database write. The existing receipt prevents a second inbox row. The
worker counts acknowledged entries, including duplicates. The consumer has no
Events database credentials and cannot validate stale reminders, so unexpected
reminders stay pending until an authorized validator is available.

Use the [worker tests](../../tests/announcement-workers.test.ts) and
[inbox tests](../../tests/announcement-inbox.test.ts). A disposable PostgreSQL
`CU059_TEST_URL` and loopback `ANNOUNCEMENT_TEST_VALKEY_URL` enable the recovery
case. The roster is simulated. Production certificate trust needs a staging check.
