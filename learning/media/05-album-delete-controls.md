# 05 · Album delete controls

[Previous: Photo deletion](04-photo-deletion.md) · [Media learning path](README.md) · [Next: Folder and cover screens](07-folder-cover-screens.md)

The web and native albums call the existing Media delete route from an explicit
confirmation. The photo response has no uploader or owner fields, so the
screens do not decide who can delete a particular row. They explain that only
the uploader or group owner can delete. The API checks current membership and
uploader or owner rights; a denial is shown as a safe error.

## Shared client

`createMediaClient.remove(group, id, key, signal)` validates UUID path values
and a 16–512 character idempotency key, then constructs the URL from the
configured gateway. The key is kept by `useAlbum` for that photo after a failed
request, so pressing Delete again retries the same operation. The client treats
204 as success without trying to parse a response body. It clears conditional
GET snapshots around DELETE so an old ETag cache cannot return a stale album.

```ts
async remove(group: string, id: string, key: string, signal?: AbortSignal) {
  if (!uuid.test(group) || !uuid.test(id)) throw error(400);
  if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw error(400);
  snapshots.clear();
  try { await call(photoPath(group, id), 'DELETE', undefined, key, signal); }
  finally { snapshots.clear(); }
}
```

`call` awaits the in-memory session token before sending. It checks the signal
after that await, which matters because a screen can be closed while the token
provider is still working. DELETE has no JSON body, and the idempotency key is
sent in the request header.

## Album state and confirmation

The hook keeps one key per failed photo operation. It invalidates any earlier
album read when deletion begins; after success it filters the deleted ID from
local state and reloads the authoritative listing. A small deleted-ID set also
filters realtime snapshots, so a delayed snapshot cannot restore the row during
this screen session. Upload and delete operations do not run concurrently.

The browser shows inline Cancel and Delete photo controls. Hiding the browser
tab clears a pending confirmation. The native screen uses an Alert and a
`DeleteConfirmation` ticket: backgrounding, unmounting, or changing group/client
invalidates the ticket before a late Alert callback can act. Cancel only
dismisses the prompt.

After confirmed deletion, the screen aborts its current preview/download
controller. A preview is tagged with its photo ID so deleting another row does
not close it. Preview requests still check their abort signal before displaying
results.

## Before and after

| Before | After |
| --- | --- |
| Album rows offered view and download actions | Rows also offer an explicit delete confirmation |
| Client supported listing and upload | Client sends idempotent DELETE and handles bodyless 204 |
| Old reads could race a mutation | Revision checks, snapshot invalidation and deleted-ID filtering protect the current view |

`pnpm exec vitest run tests/media-client.test.ts tests/mobile-photo-confirmation.test.ts`
passed 10 tests. The browser acceptance fixture used a rendered album and
synthetic HTTP responses; it verified cancel sends no DELETE, uncertain failure
retains the same key for a manual retry, 204 succeeds, 403 retains the photo
with an explanation, and changing groups invalidates confirmation. These are
local fixtures, not deployed API or device evidence. Android export/device
checks were subsequently run as described below; iOS/device acceptance is not established.
Moderation remains a separate authorization contract.

## Verified evidence

On 24 December 2026, `pnpm check` passed lint, web/native types, contracts,
508 tests and production builds, with 211 opt-in infrastructure tests skipped.
The final focused client/native confirmation run passed 10 tests. The browser
script `node tests/acceptance/album-delete-browser.mjs` also asserts the real
scoped Album CSS is applied and saves desktop and phone-width screenshots under
`.tmp/album-delete-*.png`. These use the actual Album component with synthetic
HTTP, rather than the deployed app or a physical React Native screen.

Android export passed with a 1.9 MB Hermes bundle using a non-live gateway example.
No device acceptance or live S3 verification is claimed. A separate sandboxed
worker check encountered filesystem/OpenSSL environment errors; the successful
integrator run used the configured OpenSSL path and appropriate local filesystem
permissions. The existing LiveKit chunk-size warning is non-failing.
