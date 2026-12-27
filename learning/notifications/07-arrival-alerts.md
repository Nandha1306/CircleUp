# 07. Arrival alerts

[Previous](06-payment-reminders.md) · [Notifications index](README.md) · [How Location detects an arrival](../services/location/13-arrival-alerts.md)

When someone shares their location and agrees to it, the rest of the circle gets one inbox item when that person reaches the chosen pin.

## Before and after

| Before | Now |
| --- | --- |
| Location saved an arrival event and nobody read it | Notifications reads it and writes inbox items |
| No service could ask whether another account was suspended | Identity answers `CheckAccountStatus` |
| Live updates treated an arrival as a broken event | Live updates skips it |

## From position to inbox

```text
Ana's phone -> Location -> location.events -> arrival consumer -> inbox of Ben and Cam
                                                  |
                              asks Location, Groups and Identity first
```

Example: Ana, Ben and Cam share a circle. Ana picks the pin "Gate" and ticks the consent box. Her next good position is 5 metres from it. Location saves one `location.arrival` event. The consumer asks Groups who is in the circle, leaves Ana out, and checks Ben and Cam. Cam has muted the circle, so only Ben gets "A group member arrived at a saved place".

## Three questions before every insert

From [arrival-checks.ts](../../services/notifications/src/arrival-checks.ts), shortened:

```ts
const [arrival, member, account] = await Promise.all([
  this.call(this.location, 'LocationArrivalService', 'CheckArrivalEventCurrent', { … }),
  this.membership.eligible(groupId, userId),
  this.call(this.identity, 'ProfileService', 'CheckAccountStatus', { userId }),
]);

return arrival.current === true && member && account.active === true;
```

- `Promise.all` sends the three questions together and waits for all answers. `[arrival, member, account]` gives each answer a name, in the same order.
- `=== true` matters. An older Identity would leave `active` out, and a missing answer must never count as yes.
- If a service does not answer, `call` rejects. The event stays in the queue and is tried again after a minute. Nobody is told something that could not be checked.

An event can wait in the queue. Ana may have stopped sharing meanwhile, so the answer from a minute ago is not good enough.

## Why one item each, even after a retry

The inbox row carries the event id, and a unique index allows one row for each event and person. If the consumer stops halfway, the retry inserts only the missing rows.

## Limits

- Inbox only: no push or email.
- The message has no name or place, so a locked screen or a shared phone gives nothing away.
- An arrival is silent if sharing stopped before it was delivered.
- The local app runs the consumer. A separate worker exists but has not been deployed.

## Check it

[arrival-live.test.ts](../../tests/arrival-live.test.ts) runs real Identity, Groups, Location, PostgreSQL and Valkey. It needs the settings of the event delivery job in `ci.yml` and an empty database in `ARRIVAL_LIVE_DATABASE_URL`.

**Try it:** in the local app, add a pin, start sharing with the arrival box ticked, and open Notifications as another member.

If nothing arrives, check in this order: was the consent box ticked, is the position within 100 metres including its accuracy, is sharing still on, and has the reader muted the circle?

**Interview question:** why does the consumer ask again right before the insert, when it has just received a fresh member list?
