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

Reminder offsets are stored only. Delivery, policy management and announcements
are later work. See [event screens](03-screens.md). No CU-058 stream message is defined.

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
