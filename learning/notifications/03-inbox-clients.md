# 03. One inbox on web and mobile

[Previous · Delivery](02-delivery.md) | [Next · Personal acceptance](../../services/notifications/README.md#cu-076-personal-acceptance)

## From sign-in to the first page

Before CU-076 the web client could list notifications, show unread rows and
mark a row read. The mobile gateway screen had no inbox. Now both clients
offer all, read and unread views. The same Notifications service owns the data.

In [MobileInbox](../../apps/mobile/features/auth/MobileInbox.tsx), `const` gives
a value a name. An asynchronous function returns a Promise, a result that will
arrive later. `await` waits for that result before running the next line.

```ts
const token = await controller.accessToken();
const page = await api.notices(token, after);
```

The login controller renews the session when necessary. The [mobile adapter](../../apps/mobile/features/auth/api.ts)
passes the token to APISIX. The [web inbox](../../apps/web/features/notifications/Inbox.tsx)
uses the existing [browser session](../../packages/browser/api.ts).
Both call GET /v1/notifications. The server gets the member identity from
the session. A client cannot choose a different inbox by sending a user ID.

## Why one row can appear on two pages

The server returns items and sometimes a cursor, a string to send back for
the next page. Refresh replaces the old list. More passes the current rows
and the next page to [mergeInbox](../../packages/notifications/inbox.ts).

```ts
const prior = merged.get(item.id);
merged.set(item.id, prior?.read ? { ...item, read: true } : item);
```

A Map keeps one value for each key. Here the key is the notification ID.
`?.` safely checks a previous row that might be absent. The question mark
and colon choose between two values. If the existing row is already read,
`...item` copies the incoming fields and `read: true` keeps the confirmed read.
The read endpoint only moves in one direction.

Suppose page one has A and B unread. Mark B read. A stale second page
returns B unread and C unread. The result is A, B and C, with two unread.
Read only shows B. Switching filters never sends a write. The count covers
loaded pages until the last cursor disappears. There is no total in the API.

## Why the button waits

```ts
await api.markRead(token, item.id);
```

The mobile screen changes its row only after the server accepts the PUT.
If the connection fails, retry the action. An update for another member's
ID returns 404. Read state survives a new login because PostgreSQL stores it.
Open my circles is offered for a group reference. The normal Groups screen
checks membership again. A title or a notification kind cannot supply a URL.

Exercise: add a second copy of C to the merge test and explain why the count
stays at two. If a future API permits marking unread, revisit the rule that
keeps a confirmed read during overlap.
