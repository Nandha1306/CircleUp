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

Run the browser regressions from the repository root:

```powershell
node tests/acceptance/folder-cover-browser.mjs
node tests/acceptance/album-delete-browser.mjs
```

Both scripts start a local synthetic server and load the real styled Album.
They require installed Chrome. A folder error stays within the folder section
so a temporary folders outage does not hide the existing photo list.
