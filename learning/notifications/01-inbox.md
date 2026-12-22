# 01. Inbox requests and database readiness

[Previous: learning index](README.md) · [Next: run the Swagger checks](../../services/notifications/README.md#reproduce-the-swagger-checks)

## What changed

Before this increment, the starter answered readiness without querying PostgreSQL.
Now the [entry point](../../services/notifications/src/server.ts) passes a function
to the shared server. Passing the name leaves execution until a probe arrives.
Other services can omit the callback and retain their own readiness logic.

~~~ts
await start(
  'notifications',
  8107,
  register,
  checkDatabaseReady
);
~~~

In [db.ts](../../services/notifications/src/db.ts), the probe awaits a query
that resolves columns from all four tables with LIMIT 0. PostgreSQL checks
the schema without returning inbox data. A missing table rejects the promise.
The [server](../../packages/server/index.ts) catches the error and responds
with 503. Liveness stays independent. Apply migrations 001 and 002 in order
before starting the new server. This check cannot establish mail delivery.

## Follow a request

For a limit of two, the [repository](../../services/notifications/src/repositories/notification.repository.ts)
asks for three rows. The extra row tells it whether another page exists.

~~~ts
const hasMore = result.rows.length > limit;
const rows = result.rows.slice(0, limit);
~~~

A comparison returns true or false. The second line copies only the requested
rows. The last returned timestamp and UUID identify the next page boundary,
so equal timestamps do not hide another notification. Reuse nextCursor exactly.

When marking a record read, the [write repository](../../services/notifications/src/repositories/writes.ts)
binds the trusted account and the requested record separately.

~~~ts
export function markRead(user:string, id:string) {
  return getPool().query(
    'UPDATE notifications SET is_read=true WHERE user_id=$1 AND id=$2',[user,id]);
}
~~~

The type after each colon tells TypeScript to expect a string. PostgreSQL binds
the first array value to $1 and the second to $2. Both must match. The
[handler](../../services/notifications/src/writes.ts) returns 404 if nothing
matched, so it does not disclose a different account's records. In local mode
without verification settings or a bearer header, a fixed user supplies the first value.
With verification configured, only the signed Identity subject is accepted.
See [Delivery and authentication](02-delivery.md) for checks and revocation limits.

## Verify

Run pnpm check from the root. The route tests mock SQL. Use the linked
Chrome check for PostgreSQL persistence within a rolled-back transaction.
Try a limit of zero and expect 400 before SQL. If readiness fails, check
DATABASE_URL and both migrations. See the service README for recorded results.

### Member inbox
Choose Notifications and Load inbox. More follows the server cursor. The unread count covers loaded pages. Mark read waits for the authenticated PUT before updating the row. Group notices open My circles through WorkspaceNavigation, where membership is checked again. No invitation secret is carried in a notification.
Preferences replace the entire record. The contract has no GET for preferences, so explicitly choose both channels and all muted circles. Register browser reads an existing PushManager subscription only. No configured subscription means no device request or delivery.

The inbox merges by ID with `merged.set(item.id, previous?.read ? previous : item)`. A read row stays read on overlapping pages. Refresh starts a new map. Each replacement requires fresh confirmation. Browser registration stores only the installation ID locally and submits the existing subscription to the authenticated device endpoint.

### Combined release browser acceptance

The [release member test](../../tests/release-member-integration.test.ts) creates a unique account and circle through the real member workspace. It inserts one notification into the disposable notification database using those IDs. This fixture supplies an inbox item without requiring a running notification delivery provider. Browser assertions and database queries check marking read and saving preferences. The journey also checks refresh, the unread filter, unavailable browser push, circle navigation, profile persistence and logout.

In [Preferences](../../apps/web/features/notifications/Preferences.tsx), saving calls `confirm(false)` before sending the replacement. The checkbox must be checked again for another save. Both channels require an explicit choice because the API cannot retrieve existing preferences.

In [Inbox](../../apps/web/features/notifications/Inbox.tsx), `navigate('Groups')` uses the shared workspace navigation when an item has a circle ID. The destination checks membership through its normal API. Browser push registration only checks for an existing subscription.

The [shared workspace](../../packages/browser/Workspace.tsx) provides a React context: a value passed from a parent to descendants without adding a parameter to every component between them.

```ts
const navigate = useContext(WorkspaceNavigation);
```

`useContext` reads that value in Inbox. The provider supplies a function that selects only names present in its `pages` object. `navigate('Groups')` therefore opens an existing workspace page; it does not trust a notification to supply an arbitrary URL. Outside a workspace the value is null, so Inbox does not render this navigation button.

The preference form calls `confirm(false)` before awaiting its PUT request. `confirm` is a React state setter; passing false unchecks the controlled checkbox. The checkbox is required, so another replacement needs fresh confirmation even after a failed request. This prevents an earlier consent click from silently authorizing a later full replacement.

Run `pnpm integration:verify` with its disposable database and gateway setup. The combined-release Chrome journey passed on Node 24: stored read state survived refresh, preferences persisted, replacement confirmation reset, browser push stayed unavailable without a subscription, My circles navigation opened the list and a circle, and profile/logout checks still passed. Notification content was inserted as an explicit SQL fixture; no external provider was exercised.
