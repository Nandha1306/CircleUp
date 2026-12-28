# 01. From an invitation to one answer per member

Previous [Events index](README.md) / Next [Start an event call](02-event-calls.md)

## Who is asking?

In [routes.ts](../../services/events/src/routes.ts), Fastify runs a hook, a function
that executes before the handler. The shared hook checks the signed JWT and asks
Identity whether its session is still active. Mutual TLS (mTLS) means each end of
the connection proves its identity with a certificate.

```ts
const userId = memberFor(request)?.userId;
if (!userId) throw Error('denied');
```

The question mark stops the property lookup if there is no verified member.
This has the same effect as first checking whether memberFor returned an object
and then reading its userId. A field sent in JSON cannot supply that identity.
The [Events client](../../services/events/src/membership.ts) maps an unknown
group to HTTP 404 and an unavailable Groups server to 503.
The handler waits for Groups on every request, including retries. Only active
owners and members of a group with features available can continue. A failed
dependency check stops processing before any data is returned.

## What does a retry do?

In [repository.ts](../../services/events/src/repository.ts) a Promise represents
a result that will arrive later. The await keyword pauses this request until
the database replies. BEGIN keeps subsequent writes on one transaction.

```ts
await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`events:create:${userId}:${key}`]);
```

The dollar-one placeholder keeps data separate from SQL. The backticks build
a lock name from the caller and key. A second request waits even when the
first event does not exist yet. After commit it finds the saved event ID.
Changing the payload or group with that key yields 409. A rollback frees the
lock and undoes both writes together. A retry reads current counts.

## What is stored?

[Migration 001](../../services/events/migrations/001_events.sql) stores the instant
and zone separately. Noon on 16 January 2027 in Asia/Kolkata becomes 06:30 UTC.
The API rejects embedded null characters in title and place because PostgreSQL
cannot store them. The UTC year must fit 0001 through 9999 so the next cursor
can represent it. The list orders by instant and then event ID so simultaneous starts can be paged.
The next cursor carries both values.
JavaScript Date retains milliseconds. utcStart keeps extra fractional digits
for retry comparisons and PostgreSQL stores up to six decimal places.
The query reads UTC text so a page boundary retains all six digits. Pass it back unchanged as a query parameter.

```sql
ON CONFLICT (event_id,user_id) DO UPDATE SET choice=EXCLUDED.choice,updated_at=now()
```

The composite primary key permits only one answer for that pair. EXCLUDED is
the proposed new row. Changing yes to maybe replaces the answer, so yes drops
by one and maybe rises by one. Locking the event first serializes competing
writes while the service reads counts and commits. The counts describe stored
answers. Removing a member blocks future access but does not erase old answers.

The shared create screen offers independent reminder checkboxes for one hour,
15 minutes, one minute, and at the start. A new form selects one hour by default;
the organizer can deselect it and leave the reminder list empty.
In [screen.ts](../../packages/events-ui/screen.ts), `reminderMinutes` is a
number array: toggling an option adds its offset or removes it. Removing the final
choice produces `[]`. `buildInput`
copies that array into the request, so selecting 15 minutes and at the start
sends `[15, 0]`. Zero is a real offset and must not be filtered out as false.
Web uses checkboxes and mobile uses selected/select buttons for the same shared
state. See [scheduled delivery and restart handling](02-reminders.md). See [event screens](03-screens.md) and the announcement flow below.

## How the release launcher finds Events

Before this integration the release launcher supplied Expenses and Calls.
The [launcher](../../scripts/local/app.mts) also registers the Events listener.

```ts
  events: eventUrl,
  expenses: await address(expenses),
```

Each property pairs a service name with its private address. The first
address is already available. The second uses `await` to wait for the
listener to start. APISIX uses the [inventory](../../packages/service-inventory.json)
to match the Events port in OpenAPI to this name. A missing name can leave
the service healthy while its public path returns 404. Run the
[gateway check](../../services/events/README.md#automated-verification)
to test both sides.

## Notify the event group

See [how a notification reaches the inbox](../notifications/04-announcements.md)
for the confirmation, retry and delivery flow.

The announce route accepts only `{"action":"notify"}` for CU-059.
It checks the authenticated current membership before repository access. The
repository locks the caller and request key, checks the effective `enabled`
policy and replays a matching key. Reusing the key for another event returns 409.

For a new request PostgreSQL takes a transaction lock for that group. Other
servers sending to the same group wait their turn. The next statement counts
announcements accepted in the preceding 60 seconds, including published rows.
If Ana sends three and Ben sends two, the next new send in that group gets
HTTP 429. A retry of Ana's original key still returns 202 without using a slot.
A different group has its own five slots. Keep outbox rows at least through
the rolling minute. Migration 003 indexes the group and acceptance time.

On acceptance, the transaction inserts both the idempotency response and an
outbox JSON document. An outbox is a database table of work waiting to be
published. Since both writes commit together, a 202 means the request is
durable even when Valkey is temporarily unavailable. `occurrenceId` is unique
per accepted announce and lets downstream consumers distinguish requests.

```ts
const payload = {
  id,
  type,
  version: 1,
  source: 'events',
  occurredAt: new Date().toISOString(),
  subject: userId,
  requestId: randomUUID(),
  data: { groupId, eventId, occurrenceId: randomUUID() },
};
```

This lives in `queueNotice`. Here `type` is `'event.announce_requested'`; an edit or
cancellation uses the same function with [its own type](10-edit-cancel.md).

The publisher API is `EventAnnouncementOutbox.tick(publish)`. It serializes the
stored payload and passes the exact body string to the callback. It leases up
to ten rows without holding database locks during network I/O. Failed callbacks
are retried after five seconds. Publishing is at least once, so consumers must
deduplicate by envelope or occurrence ID. This Events-owned outbox avoids direct access to a
Notifications database. It does not prove inbox persistence or external
provider delivery. Migration 002 stores global, region and organization values,
and lookup follows the Groups policy order of global, then region, then
organization. The Groups membership RPC supplies the two scope attributes, so
Events resolves policy without reading the Groups database. This task
added the persistent gate and storage only. Admin editing, history and restore came
later; see [lesson 09](09-event-settings.md). A policy outbox remains separate work.
