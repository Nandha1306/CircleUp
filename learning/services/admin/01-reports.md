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

Tests: `tests/media-client.test.ts` and `tests/media-report.test.ts`.

## Seeing and removing a reported photo

| Before | Now |
| --- | --- |
| The admin read the report but could not see the photo | **Show photo** loads it, only when pressed |
| A removal was not in Audit | Every look and every removal has an audit entry |
| The admin removed the photo, then closed the report by hand | The removal closes the open reports about that photo |

Reports live in the Admin database and photos in the Media database. Neither
service may read the other's tables, so they talk in two ways: a **question**
when an answer is needed now, and an **event** when a fact must never be lost.

### Show photo: a question

1. The page calls `GET /v1/admin/photos/{photoId}/preview` on Media.
2. Media checks for an admin session with the global `reports` permission.
3. Media reads the processed image. The original file is never used.
4. Media asks Admin: "may this admin look at this photo now?"
5. Admin says yes only while a photo report is open, and saves the audit entry.
6. Media sends the image with `Cache-Control: no-store`, so no copy is kept.

Step 4 is a gRPC call: one service calls a function in another one. Both sides
show a certificate (mutual TLS), and Admin accepts only Media's. The function is
`RecordPhotoPreview` in [internal.proto](<../../../docs v2/internal.proto>),
served by [photo-rpc.ts](../../../services/admin/src/photo-rpc.ts).

Step 5 is one SQL statement in [photos.ts](../../../services/admin/src/photos.ts):

```sql
INSERT INTO photo_actions(actor_id,action,photo_id)
SELECT $1,'photo.previewed',$2::uuid
WHERE EXISTS (
  SELECT 1 FROM reports WHERE target_type='photo' AND target_id=$2::uuid AND status='open')
```

`INSERT … SELECT … WHERE` adds a row only if the condition is true. One added row
means "yes", so there can be no "yes" without its audit entry.

In the Media [route](../../../services/media/src/routes.ts):

```ts
const bytes = await albums.reported(photo);

if (!(await peerCall(() => previews.record(user, photo))))
  throw new MediaError(404, 'NO_OPEN_REPORT', 'No open report about this photo');
```

`!` means "not". The question comes last for two reasons: the answer is fresh,
and a photo that could not be read is not recorded as seen. If Admin does not
answer, `record` throws and the admin gets 503 without an image.

The page receives the image as a `Blob`, which is a file held in memory. In
[Reports.tsx](../../../apps/admin/features/reports/Reports.tsx):

```ts
const address = URL.createObjectURL(image);
setUrl(address);

return () => URL.revokeObjectURL(address);
```

The first line makes a temporary address for `<img>`. React runs the returned
function when the photo leaves the screen, and the address stops working.

### Remove photo: an event

**Remove photo** now asks for a reason:

```ts
await api(
  `/admin/photos/${removal.report.target.targetId}/remove`,
  'POST',
  { reason: removal.reason.trim() },
  removal.key,
);
```

`removal.key` changes only when the reason changes, so pressing **Confirm
remove** again after a failure is safe.

Media saves the event `photo.removed_by_admin` in its outbox, a table of messages
to send, in the same transaction as the removal. Both are saved or neither is.
If Admin is down, the message waits.

Admin's `PhotoRemovalConsumer` reads the message. The queue may deliver it twice,
so the event id becomes the audit row's id:

```ts
const saved = await db.query(
  `INSERT INTO photo_actions(id,actor_id,action,photo_id,reason,created_at)
   VALUES ($1,$2,'photo.removed',$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
  [event.id, actorId, photoId, reason, event.occurredAt],
);

if (!saved.rowCount) return false;
```

`ON CONFLICT (id) DO NOTHING` skips a row whose id exists. The second delivery
adds nothing and stops there. `occurredAt` is the time of the removal, not the
time Admin read the message.

The same transaction closes the reports:

```sql
WITH closed AS (
  UPDATE reports SET status='resolved'
  WHERE target_type='photo' AND target_id=$1 AND status='open' RETURNING id)
INSERT INTO report_decisions(report_id,actor_id,decision,reason,idempotency_key)
SELECT id,$2,'resolved',$3,$4 FROM closed
```

`WITH closed AS (…)` names the changed rows so the second part can use them.
Three people reported the photo: three reports close, each with the reason
"Closed automatically: an admin removed the reported photo." A report that was
already closed by hand is not `open`, so its decision stays.

**Resolve** and **Dismiss** still work. If an admin and the event reach the same
report together, one waits for the other and only the first decision is saved.
The admin then sees "This report is already closed".

The table and the longer Audit list come from
[003_photo_actions.sql](../../../services/admin/migrations/003_photo_actions.sql).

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

`report_decisions` and `photo_actions` are the audit log. The code only ever adds rows to them.

## Limits

- The buttons cover circles, members and photos. The API also accepts calls.
- A look is recorded just before the image is sent. If the connection breaks at that moment, Audit shows a look that did not reach the screen.
- If the uploader deleted the photo first, there is no admin removal to record, so close the report by hand.
- The admin sees the whole processed photo, not a small one.
- The service does not check that the reported id exists. A wrong id is only useless to the admin.
- Audit lists report decisions, looks at and removals of reported photos, and changes to the [shared lists](02-places-and-regions.md). Suspensions and policy changes stay in the service that made them.
- Reports are not in "Download my data", and they stay after an account is deleted, with only an opaque id.

## Check it

`tests/admin-reports-db.test.ts` and `tests/admin-photos-db.test.ts` run with `ADMIN_TEST_URL` pointing at a disposable PostgreSQL database. Add `ADMIN_TEST_VALKEY_URL` for the redelivery test.
`tests/admin-photo-rpc.test.ts` checks the certificates and needs OpenSSL. `ADMIN_WEB_TEST=1` runs the screen in `tests/admin-reports-web.test.ts`.

On 27 December 2026 these passed on a laptop with PostgreSQL 17 and Valkey. The full local app was not started, so the whole path through the gateway is not yet tried by hand.

If **Show photo** answers 503, check that Admin runs, and the preview settings in the [service README](../../../services/admin/README.md).
If a removal is missing from Audit, check that the photo removal worker runs. The message waits until it does.

**Try it:** in the local app, report a member, then sign in to the admin app with the first demo account and open Reports.

**Exercise:** an admin wants to reopen a report. Which rule in `001_reports.sql` stops a second decision, and what would you change?

**Interview question:** why is the reporter's id left out for admins too?
