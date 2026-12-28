# 09. Turning events on and off

[Events index](README.md) / Next [Edit or cancel an event](10-edit-cancel.md)

An admin can stop new events and announcements for everybody, for one region, or for one organization.

## Before and after

| Before | Now |
| --- | --- |
| The switch existed only as a database row | The admin app has an **Events** page |
| Off stopped announcements only | Off also stops new events and [edits](10-edit-cancel.md); cancelling still works |
| Past changes were stored but not shown | The page lists them and can restore one |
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

## History and restore

**Load policy history** asks for `/v1/admin/policies/events/history`. The answer has the newest change first, at most 100. If older ones exist it also has `nextCursor`, for example `"41"`. Send it back as `before=41` to get the changes older than version 41.

[policies.ts](../../services/events/src/policies.ts) reads one row more than it returns:

```ts
return {
  items,
  ...(rows.length > historyPage ? { nextCursor: String(items[historyPage - 1].version) } : {}),
};
```

`condition ? a : b` picks `a` when the condition is true, otherwise `b`. The three dots copy the fields of that object into the answer. So with 101 rows the answer gets `nextCursor`, and with 100 rows the field is simply not there.

**Restore version** sends the old version's number, not its value:

```json
{"scope":{"type":"region","id":"IN"},"version":"v4","expectedVersion":"v5","reason":"Undo a mistake"}
```

The server looks up what v4 contained and saves it as **v6**. v4 and v5 stay in the list. Nothing is ever deleted, so the list always shows what really happened, including the mistake.

```ts
const enabled =
  'restore' in change ? await enabledAt(client, name, change.restore) : change.enabled;
```

`'restore' in change` asks "does this object have a field called restore?". TypeScript then knows which of the two shapes it has. After this line a save and a restore are the same: same lock, same version check, same audit row.

| Situation | Answer |
| --- | --- |
| Somebody saved after you loaded the page | 412 when the request carries `If-Match` (the page always sends it), otherwise 409 |
| The version belongs to another scope, or never existed | 404 |
| The same request again with the same key | The first answer, and no second change |
| An admin for India asks for the global or another region's history | 403 |

The permission check comes first, even for a repeated request. An admin who lost access must not get an old answer.

The table never stored the *version* before a change, only the value. The history query works it out: the scope's previous change, or the last global change if the scope had no row yet, or `v1` from migration 003.

## The order matters when creating

[repository.ts](../../services/events/src/repository.ts) looks for an earlier request with the same key *before* it checks the switch. Suppose Ana creates an event, the answer is lost, and an admin turns events off. Ana's app retries. The event exists, so the honest answer is the event, not a refusal.

## Limits

- Polls and calls have no such switch here. Calls has its own page.
- The history starts with the first change made in the admin app. The original `v1` value and changes typed directly into the database were never recorded, so they are not listed and cannot be restored.
- A stale **save** still answers 409 even with `If-Match`; only restore uses 412.
- Events does not publish a `policy.changed` message, so an open member page learns about a change on its next request.

## Check it

`tests/events-policy-db.test.ts` runs with `EVENTS_TEST_URL` pointing at a disposable PostgreSQL database.
`tests/policy-history-screen.test.ts` clicks through the page in Chrome with fake replies when `POLICY_HISTORY_SCREEN_TEST=1`. Both passed locally on 27 December 2026.

**Exercise:** global is off and `organization:X` is on. Which circles can create events?

**Exercise:** the list shows v2 (off), v3 (on) and v4 (off). You restore v3. What is the new version, its value, and how many rows are listed?

**Interview question:** why does a refusal need its own code when the status is 403 anyway?
