# 10. Edit or cancel an event

Previous [Turning events on and off](09-event-settings.md) / [Events index](README.md)

## Before and after

| Before | Now |
| --- | --- |
| An event could never change | The organizer or a circle owner can edit or cancel it |
| A wrong time kept its wrong reminders | Reminders that were not sent yet follow the new time |
| Members had to be told by hand | Other members get one inbox row |

The example in this lesson: Ana made a picnic for 12:00 in Kolkata. Ben answered yes. Cam owns the circle.

## Who may change it

[repository.ts](../../services/events/src/repository.ts) has one small rule.

```ts
export function canManageEvent(organizerId: string, actor: EventActor): boolean {
  return actor.role === 'owner' || organizerId === actor.userId;
}
```

`||` means "or". Cam passes the first test, Ana the second, and Ben neither. The role comes from Groups on every request, never from the app.

The app must know whether to show the buttons, but it should not copy the rule. So [routes.ts](../../services/events/src/routes.ts) adds the answer to every event it returns.

```ts
function view(event: Event, actor: EventActor) {
  return { ...event, canManage: canManageEvent(event.organizerId, actor) };
}
```

`...event` copies all fields into a new object, and `canManage` is added to the copy. Hiding a button is only a convenience. The server checks again when the request arrives.

## Two people edit at once

Every event has a `version`, starting at 1 ([migration 008](../../services/events/migrations/008_event_changes.sql)). An edit sends back the version it was made from.

1. Ana and Cam both open the form at version 1.
2. Cam saves a new place. The event is now version 2.
3. Ana saves with version 1. The server answers `409 VERSION_CONFLICT`.

```ts
if (current.version !== input.version) throw new Error('version_conflict');
```

Without this, Ana's save would silently put the old place back. The comparison is only safe because the event row was locked first with `SELECT ... FOR UPDATE`. The second request waits there until the first commits, and then reads version 2.

## One order for both actions

Edit and cancel share a function called `change`. It receives the special part as a parameter named `apply`.

```ts
apply: (client: PoolClient, current: Event) => Promise<NoticeType | undefined>,
```

Read this as "a function that gets the database connection and the current event, and later returns which notice to send, or nothing". The order around it matters:

1. Lock the retry key, so two copies of one request take turns.
2. Lock the event. Missing gives 404; not allowed gives 403.
3. Look for a receipt of this key. If there is one, skip to step 6.
4. Run `apply`: check and save the change.
5. Save the receipt and the notice.
6. Read the event and commit.

All of it is one transaction, so either everything is saved or nothing is. Step 3 comes before the checks in `apply` on purpose. Suppose Ana's edit was saved but the answer got lost. Her retry still says version 1. Checking the version first would call that a conflict, although her own edit made the change.

`event_idempotency` from lesson 01 holds receipts for creating only, so migration 008 adds `event_change_idempotency`. Its hash includes the action. A key used to edit cannot be reused to cancel.

## Reminders follow the new time

```ts
if (timeChanged || remindersChanged) {
  await client.query(
    'DELETE FROM event_reminder_schedule WHERE event_id=$1 AND transferred_at IS NULL',
    [eventId],
  );

  await saveReminders(client, eventId);
}
```

`transferred_at` is empty until the worker hands a reminder over. Rows still waiting are removed and made again. A row that was handed over stays, and `ON CONFLICT DO NOTHING` in `saveReminders` stops a second one with the same offset.

Ana's picnic starts at 06:30 UTC with reminders 60 and 15 minutes before. At 05:30 the first one goes out. At 05:40 she moves the picnic to 08:30:

| Offset | Before | After |
| --- | --- | --- |
| 60 | sent at 05:30 | unchanged, not sent again |
| 15 | waiting for 06:15 | waiting for 08:15 |

A handed-over message can still be waiting in Valkey. [Lesson 02](02-reminders.md#when-the-event-moves-or-is-cancelled) shows the check that stops it.

Ben's yes stays after a move. The notice tells him to look again, and he can change his answer.

## Cancelling keeps the event

A deleted row would leave Ben wondering where the picnic went. So cancelling fills `cancelled_at` and `cancelled_by` and removes the waiting reminders. The event stays in the list with the label **Cancelled**. Answers, calls and announcements then get `409 EVENT_CANCELLED`.

If Cam also presses cancel, he gets the same cancelled event back and nobody is told twice. Saving an unchanged form is silent too.

Cancelling works while an admin has events turned off. Members should always be able to learn that a plan is off.

`cancelled_by` names a person, so it belongs in that person's [data download](../shared/03-download-my-data.md) and is cleared when they [delete their account](../shared/04-delete-my-account.md). The event itself stays cancelled.

## The form on web and mobile

Both apps use [screen.ts](../../packages/events-ui/screen.ts). **Edit event** fills the same form that creates events. Three details need care.

**The event's own time zone.** If Ana travels to London, her picnic is still at 12:00 in Kolkata. `zonedFields` in [winner.ts](../../packages/events-ui/winner.ts) reads the instant in the event's zone, and `zonedStart` turns it back.

**An untouched time.** The form shows minutes only. An event saved through the API at 12:00:15 would lose its seconds, and everybody would hear about a "new" time.

```ts
const sameTime = draft.date === before.date && draft.time === before.time;

return { ...input, startsAt: sameTime ? startsAt : input.startsAt, version: event.version };
```

`a ? b : c` means "if a then b, otherwise c".

**The version must not move.** The screen refreshes every ten seconds. `target` keeps the event as it was when Edit was pressed. If the form used the refreshed event, it would send the newest version with old details, and the conflict check could never help.

On a conflict the form stays open with what Ana typed. Closing it loads the latest event.

## Limits

- An offset that was already sent is not sent again, even if the event moves to next week. The update notice is the only reminder then. To change this, let the schedule hold one row per offset *and* start time, and agree on it first.
- A cancelled event cannot be restored. Create a new one. An event made from a poll keeps its link, so the poll cannot create a second event.
- Edits have no limit per minute. Announcements have five.
- The reminder check runs just before the inbox rows are saved. A change in that very short moment can still let one old reminder through.
- A call that is already running continues when the event is cancelled.
- The notice says that something changed, not what.

## Check it

Use a disposable PostgreSQL database.

```powershell
$env:EVENTS_TEST_URL='postgres://...'
$env:CU059_TEST_URL=$env:EVENTS_TEST_URL
pnpm exec vitest run tests/event-changes-db.test.ts tests/announcement-inbox.test.ts
pnpm exec vitest run tests/event-edit-ui.test.ts tests/event-web-screen.test.ts tests/events-ui.test.ts
```

The first line covers permission, conflicts, retries, reminders, cancelling and the inbox rows. The second covers the form and the buttons with a pretend server. The phone screen shares the same logic; it was type-checked, not run on a phone.

| Problem | Look at |
| --- | --- |
| Every edit gives 400 | `reminderMinutes` and `version` are required, and `sourcePollId` is not accepted |
| `/readyz` says not ready after an upgrade | Migration 008 was not applied |
| The event changed but no inbox row came | The announcement worker, then whether that member muted the circle |

**Exercise:** the picnic has reminders 60 and 15. The first was sent. Ana edits only the title. Which rows change?

**Interview question:** why is the version checked after the row lock and not before it?
