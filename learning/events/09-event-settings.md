# 09. Turning events on and off

[Events index](README.md) / Next [Edit or cancel an event](10-edit-cancel.md)

An admin can stop new events and announcements for everybody, for one region, or for one organization.

## Before and after

| Before | Now |
| --- | --- |
| The switch existed only as a database row | The admin app has an **Events** page |
| Off stopped announcements only | Off also stops new events and [edits](10-edit-cancel.md); cancelling still works |
| Any refusal looked like "you lost access" and closed the page | The page stays and says that events are turned off |

Reading events, answering them and reminders for existing events keep working. A switch-off should not surprise people who already made plans.

## Which switch counts

```sql
SELECT (settings->>'enabled')::boolean AS enabled FROM events_policy
WHERE scope IN ('global',$1,$2)
ORDER BY CASE scope WHEN 'global' THEN 0 WHEN $1 THEN 1 ELSE 2 END DESC LIMIT 1
```

Up to three rows can match. `CASE` gives each a number, `DESC` puts the highest first, and `LIMIT 1` keeps only that one. So an organization wins over its region, and a region wins over the global row.

Example: global is on and `region:IN` is off. A circle in India gets `FEATURE_DISABLED`. A circle in the US can still create events.

## Saving safely

The page sends the version it loaded, such as `v3`. If another admin saved in between, the version is now `v4` and the answer is `409 VERSION_CONFLICT`. Reload, look again, then save. Without this, the second admin would undo the first one's change without seeing it.

Every change adds one row to `events_policy_audit` with who, when, why, and the value before and after.

## The order matters when creating

[repository.ts](../../services/events/src/repository.ts) looks for an earlier request with the same key *before* it checks the switch. Suppose Ana creates an event, the answer is lost, and an admin turns events off. Ana's app retries. The event exists, so the honest answer is the event, not a refusal.

## Limits

- Polls and calls have no such switch here. Calls has its own page.
- The page does not show the history yet; it is stored in the table.

## Check it

`tests/events-policy-db.test.ts` runs with `EVENTS_TEST_URL` pointing at a disposable PostgreSQL database.

**Exercise:** global is off and `organization:X` is on. Which circles can create events?

**Interview question:** why does a refusal need its own code when the status is 403 anyway?
