# 19. The "you are now 18" notice

[Previous: private parent list](18-private-parent-list-rpc.md) · [Course index](README.md)

Story US-007. Read [14. Teens and parents](14-teens-and-parents.md) and
[12. The outbox](12-outbox-code-and-logic.md) first.

## Before and after

| | Before | Now |
| --- | --- | --- |
| Who is an adult | Calculated from the date of birth | The same, not changed |
| Parent access | Ends on the 18th birthday | The same, not changed |
| Telling the member | Nothing | One inbox message |

The job does **not** end parent access. That already happens by itself, even when this job is
stopped. The job only tells the member.

```text
Identity job -> adult_notices + event_outbox (one transaction)
             -> Identity publisher -> Valkey stream identity.events
             -> Notifications consumer -> one inbox row
```

## 1. The rule is not new

[turning-18.ts](../../../services/identity/src/guardians/turning-18.ts) uses `isAdult` from
[rules.ts](../../../services/identity/src/guardians/rules.ts). Days are counted in **UTC**.

| Born | Told on | Why |
| --- | --- | --- |
| 10 March 2008 | 10 March 2026, 00:00 UTC | 18 birthdays completed |
| 29 February 2008 | 1 March 2026 | 2026 has no 29 February |

In India (UTC+5:30), midnight UTC is 05:30 in the morning.

## 2. Finding the members

```sql
SELECT a.id, a.date_of_birth::text AS "dateOfBirth"
FROM identity.accounts a
WHERE a.date_of_birth <= $1::date - make_interval(years => $2)
  AND NOT a.suspended
  AND EXISTS (SELECT 1 FROM identity.guardian_links l WHERE l.child_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM identity.adult_notices n WHERE n.account_id = a.id)
  AND NOT EXISTS (
    SELECT 1 FROM identity.account_deletions d
    WHERE d.account_id = a.id AND d.status IN ('SCHEDULED', 'ERASING')
  )
ORDER BY a.id
LIMIT $3
FOR UPDATE OF a SKIP LOCKED
```

- `EXISTS (SELECT 1 ...)` asks "is there at least one row?".
- `child_id = a.id`: the member once asked a parent. The status does not matter, so ended links
  count too. Only a person under 18 can ask, so people who registered as adults are never found.
- `NOT EXISTS ... adult_notices`: the member was not handled before. The query says "18 or older",
  not "birthday is today", so a day when the job was stopped is caught up later.
- A suspended member, or one who asked for deletion, is left out. If they come back, the next run
  finds them.
- `FOR UPDATE ... SKIP LOCKED` locks the found rows. A second worker skips locked rows instead of
  waiting.

## 3. Exactly one event

```ts
const recorded = await client.query(
  `INSERT INTO identity.adult_notices(account_id, event_id, recorded_at)
   VALUES ($1, $2, $3)
   ON CONFLICT (account_id) DO NOTHING`,
  [id, eventId, new Date(now)],
);

// Another worker may have finished this account after our list was read.
if (!recorded.rowCount) continue;

await enqueueBecameAdult(client, { ... });
```

- `account_id` is the **primary key**, so the table can hold only one row for each member.
- `rowCount` is the number of rows added. `!0` is `true`, so with no new row, `continue` jumps to
  the next member and writes no event.
- Both inserts use the same `client`, inside one `BEGIN` and `COMMIT`. If the event cannot be
  saved, the record is undone too, and the next run tries again.

Example: workers A and B start together. A locks Mia and saves her. B either skips Mia (locked),
or finds her row already there. One event exists.

The event holds only the member's id, never a birth date:

```json
{ "type": "member.became_adult", "subject": "<user id>", "data": { "userId": "<user id>" } }
```

Its time is close to the birthday, so treat the stream as private, as before.

## 4. The migration and the first deployment

[010_adult_notices.sql](../../../services/identity/migrations/010_adult_notices.sql) does three things:

1. It creates `adult_notices`.
2. It adds a row for every member with a parent link who is **already** 18. This is the
   **baseline**. Their `event_id` is empty and they get no message. It includes members whose
   birthday is the day of the deployment.
3. `event_outbox.session_id` may now be empty, because this event is not about a login. A `CHECK`
   still requires it for every other type of event. It uses `IS NOT DISTINCT FROM` instead of `=`:
   with a missing type, `=` gives `NULL`, and a `CHECK` accepts `NULL`.

The row is deleted with the account (`ON DELETE CASCADE`). "Download my data" shows its time as
`adultNoticeAt`. Baseline members got no notice, so for them it is `null`.

Birthday events wait in the same table as sign-out events. The publisher takes sign-outs first, so
many birthdays on one day cannot delay a sign-out.

## 5. The inbox row

[adult-notice.ts](../../../services/notifications/src/adult-notice.ts) reads `identity.events` with
its own bookmark, `notifications-adult-v1`. The same stream carries sign-outs and sign-in codes.
Those return 0 and are acknowledged.

```ts
const result = await getPool().query(
  `INSERT INTO notifications(event_id,user_id,kind,title)
   VALUES($1,$2,$3,$4)
   ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING`,
  [event.id, event.data.userId, event.type, title],
);
```

- The same event delivered twice adds nothing.
- There is no `group_id`. So a muted circle cannot hide the message, and the web and phone inbox
  show no "Open my circles" button, because both check `item.groupId` first.

The text is **"You are now 18. Parent links no longer give access to your circles."** We did not
write "Your parent can no longer see your circles", because that is not always true:

- a parent who is a **member** of the same circle still sees it, as every member does;
- some teens asked a parent who never accepted.

## 6. Running it

```bash
pnpm identity:migrate
pnpm identity:turning-18       # finds members, checks every minute
pnpm identity:publish          # the existing publisher
pnpm notifications:turning-18  # adds the inbox row
```

Each worker prints `{"status":"healthy","processed":0}` when it is ready. The images contain
`turning-18-worker.mjs` (Identity) and `adult-notice-worker.mjs` (Notifications). The local app
([app.mts](../../../scripts/local/app.mts)) runs both parts itself.

**Deployment order**

1. Realtime and every other reader of `identity.events`, with the new contract file. An older
   Realtime puts the unknown event in its dead-letter stream after five attempts.
2. Identity migration 010, then the Identity server and publisher.
3. The Notifications worker, then the Identity job.

To stop the feature, stop the job. Keep the table, or members would be told again.

## Test it

Use throwaway databases. The Identity database must be named `circleup_identity`.

```bash
IDENTITY_DB_TEST=1 IDENTITY_DATABASE_URL=postgres://.../circleup_identity \
pnpm exec vitest run tests/turning-18-db.test.ts

CU059_TEST_URL=postgres://.../DB ACTIVITY_TEST_VALKEY_URL=redis://127.0.0.1:6379/6 \
pnpm exec vitest run tests/adult-notice-db.test.ts
```

Expected: 11 and 5 tests pass. Without the variables they are skipped.

**No message?** Look in `identity.adult_notices`:

| Row | Meaning |
| --- | --- |
| None | Not 18 yet in UTC, no parent link, suspended, waiting for deletion, or the job is not running |
| Empty `event_id` | The member was already 18 at the first deployment |
| Filled `event_id` | The event was written; check the publisher and the Notifications worker |

## Limits

- If the publisher or the Notifications worker is down for more than 7 days, a notice written before
  the member asked for deletion can still arrive after their data is erased. It would leave one
  inbox row with only the old user id and the fixed text.
- Nobody has checked the message by hand on the web or on a phone.
- Changing one parent for another is not built. Its rules are not decided.

## Exercise and interview questions

1. Change the notice to one day later. Which test fails first?
2. Why does the query not ask for "birthday is today"?
3. Why are the record and the event saved in one transaction?
