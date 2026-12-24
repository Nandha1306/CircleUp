# 06 · Media folders

[Previous: Album delete controls](05-album-delete-controls.md) · [Next: Folder and cover screens](07-folder-cover-screens.md) · [Media learning path](README.md)

Folders organize photos already stored by Media. Folder deletion unfiles photos; it does not delete their objects or change the group's byte totals. The group owner can create, rename, delete, move photos and select a cover. Any current member can list folders and photos. Every route checks current membership, and every write checks the current Media policy.

## Request flow

`routes.ts` parses the path, query, body and `Idempotency-Key`, then calls the trusted Groups membership adapter. The `ownerOnly` check uses the membership role returned by Groups. A browser supplied role is never accepted. The route then calls `FolderStore`, which checks the policy again while holding the shared policy lock in its transaction.

```ts
await lockPolicies(client);
if (!(await new PolicyStore(this.pool).effective(client, context)).enabled) {
  throw new MediaError(403, 'MEDIA_DISABLED', 'Media is unavailable');
}
await client.query('SELECT group_id FROM media.albums WHERE group_id=$1 FOR UPDATE', [group]);
```

`lockPolicies` is a PostgreSQL advisory lock: a database-wide coordination point with a stable string key. Policy updates take the exclusive version of the same lock. The album row is then locked before a folder or photo row. Upload completion, worker processing and deletion already use this album lock, so operations in one group serialize and cannot race a cover or folder move into an inconsistent state.

## Store write and retry

Each write hashes its group, target, operation and normalized payload. Its receipt is stored in the same transaction as the folder update and an outbox event. Reusing a key with a different request returns `409 IDEMPOTENCY_MISMATCH`. Authorization and active resource checks happen before replay is returned. A replay of a create whose folder was later deleted returns a conflict instead of exposing a deleted folder.

```ts
const requestHash = hash({ group, folder, operation, payload });
return transaction(this.pool, async client => {
  await lockPolicies(client);
  // Check policy, lock the group album, validate receipt and resources.
  // Apply the write, then insert its receipt and outbox event before commit.
});
```

The name is trimmed and must contain 1 to 80 characters. `folderId: null` means unfile a photo; the photo still exists and still consumes its existing quota. Setting a cover requires a ready photo in that same group and folder. Moving a cover photo clears the old cover. Photo deletion also clears the cover within its deletion transaction.

## Reading and pagination

Folder pages use `(created_at, id)` keyset ordering. The cursor includes the group UUID, preventing it from being reused for another group. Timestamps retain PostgreSQL's microseconds; converting them to JavaScript `Date` alone would lose precision and could skip or repeat rows.

The existing photo list stays backward compatible: omitting `folderId` lists every visible photo; `folderId=unfiled` lists photos with no folder; a UUID lists one active folder. New photo cursors bind both the group and this filter. Existing unfiltered cursor tokens without those fields remain accepted for compatibility.

## Migration and event

Migration `008-media-folders.sql` adds soft-deleted folder rows, a nullable photo folder reference, scoped receipt rows and indexes for stable listing. The composite `(group_id, folder_id)` foreign key prevents a photo from referencing another group's folder. Folder writes append `media.folder.changed` to the Media outbox in the transaction. The event includes the action, group and folder; photo moves also include the photo ID and previous folder ID.

## Before and after

| Before | After |
| --- | --- |
| Photos appeared in one shared album list | Photos can be listed across all folders, unfiled, or in one active folder |
| Owners could delete photos but had no folder operations | Owners can manage folder names, membership, and ready-photo covers |
| Cover selection had no persisted source | Cover IDs point to ready photos and use the existing authenticated thumbnail route |

## Verification

The HTTP contract tests cover owner creation, name trimming, member denial and former-member retry denial. The PostgreSQL test exercises receipts, create/rename/delete, ready-photo cover changes, cover clearing on move and photo deletion, and preservation of a filed photo and quota when its folder is deleted. Run the full Media database suite with `pnpm media:test:db` after applying migrations to the dedicated Media database.

`tests/media-folder-pagination-db.test.ts` checks microsecond-precision folder
pagination, generated filtered-photo cursors, cross-group/filter cursor rejection,
and eight concurrent create retries yielding one folder and one event. New photo
cursors include group and filter; legacy unbound cursors remain accepted only
for the unfiltered listing. Omitted `folderId` means all photos; `unfiled` means
no folder. A UUID selects that folder's photos. Covers return a photo ID, not a
public object address: use the existing authenticated thumbnail content route.

The event contract includes both a folder creation example and an unfile move
example with `folderId: null`. Move events carry the previous folder and photo
ID. A folder delete preserves bytes and quota, while photo deletion still uses
its existing quota/accounting path and clears any cover in the same transaction.

Verified locally on 24 December 2026: six focused folder HTTP/database tests
passed; the complete Media PostgreSQL suite passed 42 tests with one skipped
TLS/Valkey worker-delivery fixture. A fresh disposable database schema applied
migrations 1–8 and passed all four folder lifecycle/pagination database tests.
Contract validation passed 87 paths and 25 event examples. Fixtures use synthetic
accounts and local PostgreSQL. Live AWS, gateway deployment and CU-079 web/native
folder screens are not established by these checks. Apply migration 008 before
deploying the updated Media service; no storage-object migration is required.

The final focused lifecycle run also rejects cross-group moves and processing-photo covers, and verifies explicit unfile/refile. Folder deletion is logical and preserves photo bytes; photo removal and storage cleanup continue to use the existing deletion workflow. No client UI changes are included in CU-078.

The complete `pnpm check` passed lint, web/native TypeScript, 87 OpenAPI paths,
25 event examples, 513 tests and production web/admin builds; 215 opt-in
infrastructure tests were skipped. The separately enabled Media database suite
is reported above rather than included in that pass count. The LiveKit bundle
size warning is non-failing. CU-079 screens and deployed acceptance are still
pending; these backend results do not establish real-phone or AWS acceptance.

Before publication, release cfe3f05 (including native Calls) was integrated. Frozen dependencies were installed from its unchanged lockfile. The integrated test run passed 527 tests with 215 skipped; the separate Media PostgreSQL suite again passed 42 tests with one skipped. Initial missing LiveKit module errors were resolved by installing the already-pinned release dependencies, without changing CU-078 dependencies.
