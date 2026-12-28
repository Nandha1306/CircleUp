# 02. From a reminder setting to an inbox row

Previous [01. Create and RSVP](01-events.md) / Next [Personal check](../../services/events/README.md#cu-142-personal-check)

Before CU-142, Events stored the minutes and waited for a person to request
an announcement. Now creating the event also saves a schedule. A background
worker checks that schedule even when the browser is closed.

## Turn a local time into deadlines

For a picnic at 12:00 in Kolkata (+05:30), Events stores the instant 06:30 UTC.
The time zone name is for display. Subtracting the offset again would send
the reminder five and a half hours early. PostgreSQL's `timestamptz` represents
one instant even across a daylight saving change.

[Creation](../../services/events/src/repository.ts) uses this SQL expression.

```sql
e.starts_at - reminder.minutes * interval '1 minute'
```

`unnest` turns the array into rows. For [15, 0, 15], the calculation gives
06:15, 06:30 and 06:15. The [primary key](../../services/events/migrations/005_reminders.sql)
allows each event and minute pair only once. An empty list creates no rows.
The event, schedule and retry key commit together, so a failed creation
leaves no reminder. Migration 005 also schedules existing future events.

## Claim work safely

In [the outbox](../../services/events/src/outbox.ts), `?` makes a parameter
optional. A Promise is a result available later. Here the number counts rows
moved into the outbox, a database table holding messages waiting to be sent.

```ts
async scheduleReminders(now?: Date): Promise<number> {
```

Tests supply a Date. The [local worker](../../scripts/local/app.mts) omits it
so the database supplies the time. At 06:14:59.999 the first row waits. At
06:15 it qualifies. If the worker restarts at 06:17 the same row still qualifies.
At 06:17 the event still has 13 minutes left. If both the 60 and 15 minute
reminders were missed, queue only the 06:15 occurrence. If the worker first
checks at 06:31, discard both and the missed at-start reminder.

```sql
LIMIT 100 FOR NO KEY UPDATE OF e SKIP LOCKED
```

Lock the event before processing all its due offsets. One worker can claim
up to 100 events. Other workers skip locked events, so they cannot split a
backlog and publish competing reminders. The statement marks all due rows
processed using the existing `transferred_at` marker. Only the latest eligible
row per event enters the outbox. Count outbox rows to measure messages.
A rollback undoes both writes. Future offsets stay pending.

```ts
this.startedAt ??= result.rows[0].checked_at;
```

The TypeScript operator `??=` assigns only when the field is missing. The first
successful poll saves the database time, even if no work was due. A worker
already running at 06:30 can deliver offset zero on its next poll and retry
a failed handoff. A worker starting after 06:30 cannot replay it. The local
consumer checks the saved occurrence again after fetching the roster. A
positive offset expires at start or when a later offset becomes due. This
also covers messages waiting in Valkey or the outbox during a restart.
An expired message gets a receipt with no inbox recipients. A failed lookup
is retried.

## When the event moves or is cancelled

Lesson [10](10-edit-cancel.md) lets the organizer change the time. A reminder may
already be waiting in the outbox or Valkey for the old time, where Events cannot
take it back. So `canDeliverReminder` also compares the saved deadline with the event
as it is now.

```sql
AND e.cancelled_at IS NULL
AND s.reminder_minutes = ANY(e.reminder_minutes)
AND s.due_at = e.starts_at - s.reminder_minutes * interval '1 minute'
```

`ANY` asks whether the array still contains this offset. The last line repeats the
calculation used when the row was saved. If a picnic moves from 06:30 to 06:35 UTC
after its one-hour reminder was sent, the old row says 05:30 but the sum now gives
05:35. They differ, so a message still waiting is dropped. After a longer move the old
row is gone and a new row has a new `occurrence_id`, so the old message finds no row.

## One delivery per offset

The publisher retries failures after five seconds. A crashed publisher's
lease expires after 60 seconds. A crash after Valkey accepts a message can
produce two stream entries with the same saved ID. Each offset also has a
stable occurrence ID. [Notifications](../../services/notifications/src/announcements.ts)
checks both IDs, asks Groups for current members and saves the receipt and
unmuted inbox rows together. Only then does it acknowledge the stream entry.
See [the receipt example](../notifications/04-announcements.md).

If the inbox stays empty, check the demo group, mute setting, migration and
worker health. The [local consumer](../notifications/04-announcements.md)
uses the Notifications workload certificate to ask Groups for eligible members.
A lookup failure leaves work pending. Deployment needs worker hosting and
private RPC configuration. No push or email adapter runs here.

## Verified local run (25 December)

Personal two-profile Chrome acceptance on `cu142demo25` confirmed that `{1,0}`
delivered two distinct reminders (`13:58:00` and `13:59:00` IST), `{60,15}`
created 10 minutes before start consolidated to one immediate reminder
(`14:01:01` IST), and a muted circle recorded an `announcement_receipts` row
(`14:04:44` IST) with zero inbox rows for the muted member before restoring
`muted_group_ids = {}`. Production member-list RPC integration remains a
documented limitation until the approved Groups RPC merges.

Exercise: change 15 to 45 in a new event. What UTC time should you see?
Why would deduplicating by event ID alone lose the zero-minute reminder?
