# 01. Reports and the audit log

[Index](README.md) · Next: [Places and regions](02-places-and-regions.md)

A member can report their circle or another member. An admin reads the report and closes it with a reason.

## Before and after

| Before | Now |
| --- | --- |
| Reports existed only in the contract | A service on port 8111 stores them |
| The Audit page had nothing to load | It lists every decision about a report |
| Other admin permissions could not cover reports | A `reports` permission, for global admins only |

## One report from start to end

Ana finds Ben's messages rude.

1. In the circle screen Ana presses **Report a problem**, then **Report Ben**, and writes a reason.
2. The app sends `POST /v1/reports` with `{ targetType: 'user', targetId: <Ben>, reason }`.
3. The service saves it as `open`. Ben is not told.
4. An admin opens **Reports**, reads it, and presses **Resolve** or **Dismiss** with a reason.
5. The report closes and one row appears in **Audit**.

The admin acts on Ben separately, on the Users page. A report never suspends anybody by itself.

## Checks before saving

From [reports.ts](../../../services/admin/src/reports.ts):

```ts
if (state.repeated) throw new AdminError(409, 'ALREADY_REPORTED');
if (state.today >= REPORTS_PER_DAY) throw new AdminError(429, 'TOO_MANY_REPORTS');
```

Without these two lines one angry person could fill the queue. Both numbers come from a query, so two requests at the same moment could each read 19 and both be saved. This line stops that:

```ts
await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['report:' + reporterId]);
```

It is a lock with a name. A second request with the same name waits until the first transaction ends. Other people are not slowed down, because their names differ.

## Reporting a photo

In the album, **Report photo** opens a reason box under a ready photo. Web and
phone share [useReport.ts](../../../packages/media-client/useReport.ts) and the
`report` method of the [media client](../../../packages/media-client/index.ts):

```ts
const body = { targetType: 'photo', targetId: photoId, reason: text };
await call('/reports', 'POST', body, key, signal);
```

A React "hook" is a function starting with `use` that keeps screen state. This
one holds which photo is open, the reason, a busy flag and a message. The retry
key comes from the text being sent:

```ts
await client.report(photoId, text, keys.current.key('report', target), signal);
```

Here `target` is `[photoId, text]`. Say the answer is lost on a bad connection
and you press Send again: same photo and words, same key, so the service returns
the first report instead of saving a second. Change a word and you get a new
key; the service then says you already reported this photo (409). After 20
reports in a day it says 429. The box closes when you change folder or circle,
or hide the app.

On the admin **Reports** page, an open photo report has **Remove photo** with a
confirmation. It calls Media, which needs the same `reports` permission (see
[photo deletion](../../media/04-photo-deletion.md#admin-removal-of-a-reported-photo)).
The report stays open, so the admin then resolves it with a reason:

```ts
await api(
  `/admin/photos/${removal.report.target.targetId}/remove`,
  'POST',
  undefined,
  removal.key,
);
```

`undefined` means no request body. `removal.key` was made when the confirmation
opened, so pressing **Confirm remove** again after a failure is safe.

Tests: `tests/media-client.test.ts` and `tests/media-report.test.ts`.

## Who sent it stays hidden

```ts
function view(row: ReportRow): Report {
  return {
    id: row.id,
    target: { targetType: row.target_type, targetId: row.target_id, reason: row.reason },
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}
```

The database row has `reporter_id`. `view` copies named fields into a new object, so the id cannot slip into an answer, not even for an admin.

## One final decision

`SELECT … FOR UPDATE` locks the report row. If two admins press at the same time, the second waits, sees that the report is closed, and gets `409 ALREADY_DECIDED`. The new status and the audit row are saved in one transaction, so a closed report always has a reason.

`report_decisions` is the audit log. The code only ever adds rows to it.

## Limits

- The buttons cover circles, members and photos. The API also accepts calls.
- The admin reads the report text but cannot see the reported photo.
- The service does not check that the reported id exists. A wrong id is only useless to the admin.
- Audit lists report decisions and changes to the [shared lists](02-places-and-regions.md). Suspensions and policy changes stay in the service that made them.
- Reports are not in "Download my data", and they stay after an account is deleted, with only an opaque id.

## Check it

`tests/admin-reports-db.test.ts` runs with `ADMIN_TEST_URL` pointing at a disposable PostgreSQL database.

**Try it:** in the local app, report a member, then sign in to the admin app with the first demo account and open Reports.

**Exercise:** an admin wants to reopen a report. Which rule in `001_reports.sql` stops a second decision, and what would you change?

**Interview question:** why is the reporter's id left out for admins too?
