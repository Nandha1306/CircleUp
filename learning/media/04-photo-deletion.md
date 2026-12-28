# 04 · Photo deletion

[Previous: S3 staging](03-s3-staging-iam.md) · [Next: album delete controls](05-album-delete-controls.md) · [Media learning path](README.md)

## Request and permission

The [route](../../services/media/src/routes.ts) handles
`DELETE /v1/groups/{groupId}/photos/{photoId}` with a bearer session and an
`Idempotency-Key` containing 16–512 characters. A key identifies one caller's
deletion of one photo. The same key with another photo returns 409. A successful
request returns 204 with no body.

```ts
const membership = await peerCall(() => dependencies.access.membership(user, group));
membershipContext(membership, true);
await dependencies.deletions.delete(user, group, photo, key, membership.role, request.id);
```

`await` pauses the function until the membership request finishes. The callback
inside `peerCall` lets the helper bound the peer request. The verified session
supplies `user`; the Groups response supplies `role`. The second argument permits
deletion when group features are disabled, so current members can still remove
their photos. Inactive membership is still rejected on every retry. The store
allows the uploader or current owner and denies other members. An admin with the
global `reports` permission has a separate address, described next.

## Admin removal of a reported photo

`POST /v1/admin/photos/{photoId}/remove` takes an `Idempotency-Key` and
`{ "reason": "…" }`, and answers 204. The flow: a member reports the photo, the
admin looks at it and removes it with a reason, and the report closes by itself.

The address starts with `/v1/admin/`, so the shared login hook accepts only an
admin token (both sign-in codes). The [route](../../services/media/src/routes.ts)
then checks the permission before it looks at the photo ID. The preview and the
removal share this check in `reportsAdmin`:

```ts
// A setup without the reports check refuses everyone.
if (!access.authorizeReports)
  throw new MediaError(403, 'ADMIN_SCOPE_DENIED', 'Reports permission required');

await peerCall(() => access.authorizeReports!(user, request));
```

`authorizeReports?` in the [access interface](../../services/media/src/access.ts)
has a `?`, which means the function may be missing. Missing must mean "no", not
"allowed". This is called failing closed. The `!` tells TypeScript that we have
already checked it exists, because it forgets that inside the arrow function.
The [member access](../../services/media/src/member-access.ts) version asks for
exactly one thing:

```ts
requirePolicyAdmin(request, 'reports', { type: 'global' });
```

A `media` policy admin cannot remove photos, and a `reports` admin cannot change
media limits.

The [store](../../services/media/src/deletions.ts) finds the circle, because the
report only holds the photo ID, then reuses the normal delete:

```ts
if (!rows[0]) throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');

// An admin may remove any photo, exactly as the circle owner can.
await this.delete(admin, rows[0].group_id, photo, key, 'owner', requestId, reason);
```

So quota, folder cover, hiding, the `photo.deleted` event and retry safety are
the same code as below. Example: the same request sent twice answers 204 twice
and frees the bytes once. The deletion receipt records which admin removed it.

The last value, `reason`, is given only here. With it, the same transaction saves
a second event for the admin Audit page:

```ts
if (adminReason) {
  const removal = {
    ...event,
    id: randomUUID(),
    type: 'photo.removed_by_admin',
    data: { ...event.data, actorId: user, reason: adminReason }
  };
```

`...event` copies the fields of `photo.deleted`; the lines after it replace some
of them. A removal and its record are saved together, so the record is not lost
when Admin is down. A photo that is already deleted gets no second record.

How Admin uses this event, and how an admin sees the photo first, is in
[Reports and the audit log](../services/admin/01-reports.md#seeing-and-removing-a-reported-photo).

**Exercise:** why is the permission checked before the photo ID? (Otherwise a
refused caller could learn whether an ID is valid or exists.)

## Transaction and cleanup

[DeletionStore](../../services/media/src/deletions.ts) uses a PostgreSQL
transaction. An advisory lock serializes requests using the same caller and key.
The album row is locked before the photo row, matching uploads and processing.

```ts
if (row.status === 'reserved') {
  await client.query('UPDATE media.albums SET reserved_bytes=reserved_bytes-$2 WHERE group_id=$1', [group, row.bytes]);
} else if (row.status === 'submitted' || row.status === 'ready') {
  await client.query('UPDATE media.albums SET used_bytes=used_bytes-$2 WHERE group_id=$1', [group, row.bytes]);
}
```

SQL `$1` and `$2` refer to values in the array. A reserved photo uses reserved
quota, while submitted and ready photos use used quota. Rejected and expired
photos have already released quota. The transaction marks the row deleted,
records the receipt and writes a `photo.deleted` outbox event. Replays retain
the tombstone and cannot release quota again.

The [album store](../../services/media/src/albums.ts) excludes the tombstone from
metadata and content. The [upload store](../../services/media/src/uploads.ts)
checks deletion before completion receipt replay. The
[image worker](../../services/media/src/image-worker.ts) records a receipt for a
late submitted job without processing it. The API's periodic cleanup removes
the original, approved image and thumbnail. A failed removal leaves the durable
marker for the next sweep. An S3 delete in a versioned bucket can create a
delete marker; it does not prove historical versions were purged.

## Before and after

| Before | After |
| --- | --- |
| Albums expose submitted, ready and rejected metadata | Deleted photos disappear immediately |
| Quota moves on completion or releases on rejection/expiry | Deletion releases the remaining quota once |
| Cleanup handles expired and rejected originals/derivatives | Deleted photos also queue all three objects for cleanup |
| Submitted jobs process available photos | Late jobs for deleted photos are acknowledged without restoring content |

[Migration 007](../../services/media/migrations/007-photo-deletion.sql) adds the
deleted state, timestamp and receipt table. Apply migrations before starting
the updated services. Run `pnpm exec vitest run tests/media-delete.test.ts` for
HTTP checks and `pnpm media:test:db` with the dedicated test database for the
transaction tests. The tests use isolated groups and local objects. Live AWS
version cleanup remains unverified.

## Local verification

On 24 December 2026, migrations 1–7 applied to a dedicated disposable
`circleup_media` PostgreSQL instance. The new deletion/HTTP tests passed six
tests. The full Media database suite then passed 38 tests with one skipped
TLS/Valkey worker-delivery case because its dedicated fixture was not supplied.
It includes real completion and image-processing races against deletion,
concurrent receipts/quota checks and a targeted object-removal outage/retry.
The general test run passed 466 tests with 211 opt-in infrastructure tests
skipped. The database suite was run separately with its real local database
and file storage enabled; these counts are separate runs, not additive coverage.

The cleanup-outage test fails removal for the target original key specifically,
so random UUID ordering cannot make it fail a different pending photo. This
tests durable retry without depending on cleanup iteration order. No real AWS
request, historical-version purge, deployed gateway acceptance or moderation
authorization acceptance is established by these local fixtures. The API
contract is implemented here; delete buttons in web/native album screens are
outside this backend increment.

## The local app needs the deletion store too

The Media routes receive their stores as an object. `deletions` is optional, so
TypeScript did not complain when the [local launcher](../../scripts/local/app.mts)
left it out. The route then answered every delete with 503. The launcher now
passes the store, as the deployed server already did:

```ts
// Without this store, Media answers every delete request with 503.
deletions: new DeletionStore(mediaPool),
```

`new DeletionStore(mediaPool)` creates the store with the Media database
connections. Restart the local app after pulling this change.

To check the whole path, stop any running local app, then run this in PowerShell:

```powershell
$env:NODE_ENV = 'test'; $env:CU032_ACCEPTANCE = '1'; pnpm local:up
```

The [acceptance check](../../tests/acceptance/photo-deletion.ts) uses a new
circle. It uploads a photo through the gateway, checks that another member gets
403, deletes the photo as its uploader and checks that it has left the album.

On 27 December 2026 the admin-route tests in `tests/media-delete.test.ts` passed
with real signed tokens, and `tests/media-delete-db.test.ts` passed all 6 tests
against a disposable PostgreSQL 17 database. The buttons on web, phone and admin
screens have not been tried by hand.

Try tracing a ready photo through deletion, then explain which quota column
changes and what happens if object storage is temporarily unavailable.
