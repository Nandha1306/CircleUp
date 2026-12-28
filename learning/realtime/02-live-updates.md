# Live updates for money, events and photos

[Previous](01-release-integration.md) · [Realtime path](README.md)

## The problem

Ravi adds a ₹100 expense. Pavi has the circle open and sees nothing until a refresh.
Polls, location and calls already updated live; expenses, events and photos did not.

## Before and after

```
before: Expenses saves -> outbox -> expenses.events -> (only Notifications reads it)
after:  Expenses saves -> outbox -> expenses.events -> Realtime group feed -> circle cache
                                                          -> open screen reloads its own list
```

## The message carries no content

A screen is never given the expense. It is told "something in circle X changed" and asks the
Expenses service again, which checks membership. [group.ts](../../packages/events/group.ts):

```ts
export const snapshotTypes: Record<string, readonly string[]> = {
  expenses: ['expense.created', 'expense.updated', /* ... */],
  events: ['event.changed'],
  media: ['photo.ready', 'photo.deleted', 'photo.removed_by_admin', 'media.folder.changed'],
};
```

`Record<string, readonly string[]>` means "an object whose keys are text and whose values are
lists of text that must not be changed". The key is the producer, so an `expense.deleted`
arriving on the Events stream does not match and is quarantined.

## Saved together or not at all

[repository.ts](../../services/expenses/src/repository.ts) writes the message before `COMMIT`:

```ts
await queueExpenseEvent(client, 'expense.updated', groupId, { expenseId, actorId }, args.requestId);
await client.query('COMMIT');
```

If the save rolls back, the message rolls back too. A retried request returns early, so it
queues nothing.

## Why events have a second message type

`event.updated` also sends members a notice, so it is limited to one per minute. A second quick
edit would never reach the screens. `event.changed` is only for screens, so it has no limit:
[events repository](../../services/events/src/repository.ts). An unchanged save or a repeated
RSVP queues nothing.

## The screen side

[Expenses.tsx](../../packages/expenses-ui/Expenses.tsx) reloads when `version` rises.
`useRef` remembers the last number without redrawing, so the first load is not repeated:

```ts
const lastVersion = useRef(props.version);
useEffect(() => {
  if (lastVersion.current !== props.version) void controller.sync();
  lastVersion.current = props.version;
}, [controller, props.version]);
```

`sync()` in [controller.ts](../../packages/expenses-ui/controller.ts) is a quiet `refresh()`.
`version` rises on any change in the circle, even a location point, so it must be harmless:

- the "Expense saved." message stays
- older pages you loaded are read again, so a row you are editing does not vanish
- if the network fails, the old data and your typed text stay on screen

A processing photo is now checked every second for ten seconds, then every five
([useAlbum.ts](../../packages/media-client/useAlbum.ts)).

## Deploy order

Consumers refuse a type their copy of
[the schema](../../docs%20v2/valkey-events.schema.json) does not know. Deploy **Realtime and
Notifications first**, then Expenses and Events.

## Limits

- A circle still "forming" (below the minimum size) has no live connection.
- A quiet reload reads at most ten extra pages of expenses.
- A separate Media queue (`MEDIA_VALKEY_URL`) must trust the same certificate authority.

## Try it

`pnpm vitest run tests/live-group-feed.test.ts` — each type refreshes only its own circle.
Exercise: why must a forged `expense.deleted` on the Events stream not refresh anything?
