# 03. Shared event screen data

Previous [Event calls](02-event-calls.md) / Next [Browser acceptance](04-acceptance.md)

The browser and mobile screen use [the shared events UI package](../../packages/events-ui/). It calls the Events API with the signed member session; the API checks membership again on every request. The screen therefore does not trust a role or user ID supplied by a form.

## Turn a local date into an API input

`buildInput` receives four text fields. It checks their lengths and calendar values before creating an ISO UTC timestamp. JavaScript's local `Date` constructor applies the device time zone. Comparing its fields back to the requested values catches daylight saving gaps, where a clock time never happened.

```ts
const starts = new Date(year, month - 1, day, hour, minute);
if (starts.getHours() !== hour || starts.getMinutes() !== minute) {
  throw new Error('That local time does not exist because of a daylight saving change.');
}
return {
  title: title.trim(), place: place.trim(),
  startsAt: starts.toISOString(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};
```

Editing reuses this form, but reads the time in the event's own zone. See
[lesson 10](10-edit-cancel.md).

The API stores the instant as UTC and the zone alongside it. The screen can show the instant in the device's local zone. `reminderMinutes` is an optional array in the event response; this screen does not configure or send reminders.

## Request and state flow

`createEventApi` builds `/v1/groups/{groupId}/events` URLs and asks `MemberSessionAccess` for a bearer token. It sends no browser cookies and disables caching. List responses use `items` and an optional `nextCursor`; the hook requests five at a time. `more()` appends only unseen IDs so returning to an existing page does not duplicate rows.

`useEvents` owns list, detail, busy, error and access-denied state. It keeps the current AbortController in a ref, a value React retains between renders. Only one foreground request can run at a time. Closing a circle or losing access cancels the request so a late response cannot restore the old data. A 401 or 403 clears event data immediately. A `version` change rechecks access while retaining the current screen until the check completes.

Event creation keeps one idempotency key for a given payload after a network failure. Retrying that payload therefore asks the server for the same event. On success, the detail opens and the list is refreshed to obtain a valid new page cursor. RSVP sends a choice and applies the returned event counts to both detail and list. The API does not return the member's current choice, so the UI must not guess it from totals.

## Why the circle can have members and still hide Events

The Groups service decides the minimum membership for each circle. In the local test, two people could see one another while the circle was forming. The third acceptance activated it. The card explains this state. In `packages/groups-ui/Groups.tsx` the following condition controls the panel.

```tsx
{Events && session && active?.status === 'active' && (
```

The server independently checks current membership. To test removal alone, start with four members so that the other three retain access after one leaves.

## Two different kinds of duplicates

The group screen renders several unrelated panels for one circle. Each sibling needs its own React key, so the key includes the panel name and the circle ID. This also resets the panel when the selected circle changes.

Pagination deals with event IDs instead. In `packages/events-ui/useEvents.ts`, a Map preserves insertion order. Receiving the same ID again updates its counts in place.

```ts
const rows = new Map(previous.map(item => [item.id, item]));
for (const item of incoming) rows.set(item.id, item);
return [...rows.values()];
```

To diagnose red browser messages, inspect the request path and response code. An idle Calls query can return `NO_ACTIVE_CALL` while the Events list returns 200. A duplicate React key warning comes from rendering sibling components.

## Limits

## Starting a call on the web

Open an event and choose audio or video under **Start call**. The app asks Events to start the call for this circle and event. Events checks membership on every request. When it returns a call ID, the existing Calls screen uses that ID to join the right room. Other members can answer or decline.

Sometimes the server creates a call but the browser loses the reply. **Try again** sends the same request identifier (the idempotency key). This lets the server recognize the retry and return the original call. The buttons are disabled while the request is running.

## Seeing another member’s changes

The group feed signals some circle changes. It does not announce every new event or vote. While the browser tab is visible, the screen also checks the Events API every ten seconds. Returning to a hidden tab triggers a check. Network delays can make updates take longer.

On the list, the app fetches enough rows to cover the pages already open. It replaces those rows together in server order and keeps one row per event ID. A cursor is the server’s bookmark for the next page. Fetching a fresh bookmark matters when someone inserts an earlier event. On details, only the selected event is fetched. Leaving details cancels the check, and a new vote takes priority over an older response. Loss of access clears protected data.
