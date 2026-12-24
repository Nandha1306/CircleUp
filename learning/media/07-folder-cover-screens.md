# 07 · Folder and cover screens

[Previous: Media folders](06-media-folders.md) · [Media learning path](README.md)

The Media folder service is described in lesson 06. PR #76 is merged into
release and integrated here. These screens use its folder routes once migration 008 is deployed.
The screens remain usable for the existing album when folder endpoints are
unavailable. Folder errors appear in the folder section.

## Reading the album

Before this change, the album showed one photo list. Members can now choose All
photos, Unfiled, or a folder. The shared client constructs gateway paths and
sends the existing bearer credential. The optional filter travels with the
cursor on every photo request.

```ts
const value=await call(groupPath(group)+'?limit=25'+(folderId?'&folderId='+encodeURIComponent(folderId):'')+(cursor?'&cursor='+encodeURIComponent(cursor):''),'GET',undefined,undefined,signal);
```

An absent filter means all photos. The string `unfiled` selects photos without
a folder. A folder UUID selects that folder. The server binds new cursors to
the group and filter. Changing the filter starts a new request lifetime in
[useAlbum](../../packages/media-client/useAlbum.ts), which aborts old requests
and checks their revision before displaying a response.

## Managing folders

The web and native screens compare the Groups owner ID with the current
session identity for presentation. Missing identity hides management controls.
The Media service checks authorization on every write.

```ts
const key = keys.current.key(operation, payload);
try {
  await perform(key, signal);
  if (signal.aborted) return false;
  keys.current.complete(operation, payload);
  await refresh();
  return !signal.aborted;
}
```

The `key` method in [useFolders](../../packages/media-client/useFolders.ts)
keeps an idempotency key for an operation and its payload. A failed request
can be retried with the same values. A successful request removes that key.
The abort signal prevents an obsolete response from updating the screen.
Folder pages load on request. Realtime updates refresh the folder list and
membership loss clears it.

The owner can create or rename a folder, move a photo to a folder or Unfiled,
and select or clear a ready photo cover. Folder deletion asks for confirmation
and unfiles its photos. Photo deletion remains a separate action. Covers use
the authenticated thumbnail endpoint through the existing Media client.

| Before | After |
| --- | --- |
| One album view | All photos, Unfiled and folder views |
| Photo deletion only | Owner folder organization and cover controls |
| No folder thumbnails | Authenticated cover previews |

## Verification

`pnpm exec vitest run tests/media-folders-client.test.ts tests/media-client.test.ts`
passed 12 tests locally. These use synthetic HTTP responses to check paths,
validation, cancellation, denied writes, response identities and retry keys.
Browser fixture checks use the actual styled web component with synthetic
HTTP. They cover create retry, move, cover selection/clearing, folder filtering,
rename, cancelled deletion, delete-to-unfile, member controls and a 390-pixel
viewport. Delayed cover completion cannot reload a previous filter; changing
filters also resets a cancelled download. The existing photo-delete browser
regression passed separately.

On 24 December 2026, `pnpm check` passed with 530 tests passed and 211 skipped.
It includes lint, both TypeScript checks, contracts, tests and production builds.
Final UI lint and TypeScript checks passed after review corrections. Android
bundle export passed using gateway mode with a non-live placeholder URL.
This proves bundling, not connectivity or a native device run.

The native screen requires
a device and deployed Media service for end-to-end acceptance. Backend
availability requires migration 008 and the updated Media service to be deployed.

After integrating release commit `98ca352` (PR #76), the Media PostgreSQL suite
passed 42 tests with one infrastructure fixture skipped. The integrated
`pnpm check` passed 532 tests with 215 skipped, including lint, TypeScript,
contracts and production builds. The additional
`tests/media-folder-client-db.test.ts` passed its opt-in integration test:
the real shared client calls Media's real Fastify routes and PostgreSQL stores
through an injected HTTP adapter. Authorization and object storage are local
test adapters, and a ready photo is seeded to isolate folder behavior. This
checks owner operations, member denial, authenticated thumbnails, unfiling,
and unchanged quota/object bytes. It does not establish gateway, AWS or device
acceptance. Enable it only with a disposable configured Media test database:

```powershell
$env:MEDIA_DB_TEST = '1'
pnpm exec vitest run tests/media-folder-client-db.test.ts
```

Synthetic browser screenshots: [desktop](images/cu079-folders-desktop.png) and
[phone width](images/cu079-folders-phone-width.png). These are the real web
component and styles with fixture data, not Android device screenshots.

Run the browser regressions from the repository root:

```powershell
node tests/acceptance/folder-cover-browser.mjs
node tests/acceptance/album-delete-browser.mjs
```

Both scripts start a local synthetic server and load the real styled Album.
They require installed Chrome. A folder error stays within the folder section
so a temporary folders outage does not hide the existing photo list.

## Folders in the local app

The [local launcher](../../scripts/local/app.mts) builds Media itself, so it must
receive the folder store as well as the deletion store:

```ts
deletions: new DeletionStore(mediaPool),
folders: new FolderStore(mediaPool),
```

`folders` is optional in the Media dependencies. Without it TypeScript reports no
error, but every folder request returns 503 and the album shows "Media folders are
unavailable". `new FolderStore(mediaPool)` creates a store that uses the launcher's
existing Media database connections. Restart the local app after pulling this change.

The [acceptance check](../../tests/acceptance/photo-deletion.ts) now covers folders
before it deletes the photo. Stop any running local app, then run in PowerShell:

```powershell
$env:NODE_ENV = 'test'; $env:CU032_ACCEPTANCE = '1'; pnpm local:up
```

It prints `ALBUM_FOLDERS_OK` and `PHOTO_DELETION_OK`; both appeared on 24 December
2026. It uses the local gateway, Groups and Media services and database. The owner
creates, renames and deletes a folder, moves a photo and sets a cover. A member can
see the folder, but gets 403 when creating or deleting one. Close the terminal
afterwards, or clear both variables before a normal start.
