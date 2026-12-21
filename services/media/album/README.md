# MO-A05 albums, uploads and approved downloads

This increment connects web and native photo pickers to A03 upload/completion
and A04 processing, then exposes authenticated album/status/content reads.
The acceptance case is a removed member attempting to download again: access
must be denied even when that person knows the photo ID or had an earlier URL.

## Data flow

1. Sign in through Identity and select an active group. The A01 mobile shell is
   carried from its feature branch into A05; Photos uses its existing slot.
2. Pick JPEG/PNG/WebP (at most 12 MiB; group policy may be lower), add an optional
   caption, reserve exact bytes, upload with progress and complete.
3. Shared transport retains reservation/completion keys and the same Blob for
   retries. A lost completion response does not repeat the upload. Changing the
   selection/caption creates a new attempt; old reservations expire normally.
4. The album polls while a photo is submitted. A04 creates approved derivatives.
5. Thumbnail/download requests carry the current in-memory bearer token to the
   configured gateway. No token is placed in a URL or device/browser storage.
6. Media checks current membership/policy and ready status, reads only the exact
   approved variant key, then rechecks membership after bounded provider I/O.

GET /v1/groups/:groupId/photos supports limit 1..100 and an opaque cursor.
Keyset pagination uses the original PostgreSQL microseconds and UUID tie-break,
so photos with the same timestamp are neither skipped nor repeated. Migration
005 adds the matching group/order index; migration 004 is required for variants.
GET /v1/groups/:groupId/photos/:photoId returns status/metadata.
GET /v1/groups/:groupId/photos/:photoId/content requires variant=thumbnail or
variant=download. Only ready WebP derivatives are served, with private/no-store,
nosniff and safe Content-Disposition. A raw original is never a fallback.

## Run locally

Requirements: Node 24, pnpm dependencies, dedicated local circleup_media DB and
migrations (`pnpm media:migrate`). The isolated demonstration uses real SQL,
private filesystem storage and image decoding, with synthetic Identity/Groups.
It never changes the global policy or another story's rows.

```sh
pnpm media:album:demo
pnpm web --mode album
```

Run the commands in separate terminals. Open localhost:5173; use a synthetic
email and code 111222. Its three landscape images are generated illustrations,
not user photos. New uploads are processed by the local fixture worker.
Native development can target the same fixture at http://127.0.0.1:17881/v1
via EXPO_PUBLIC_API_MODE=mock and EXPO_PUBLIC_API_BASE_URL. Android emulator
uses 10.0.2.2 instead of localhost. Real device testing is currently deferred.

Stop the demonstration gracefully so only its own rows are cleaned up:

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:17881/__demo/stop -Headers @{'X-CircleUp-Local-Demo'='stop'}
```

SIGINT/SIGTERM also request cleanup. A forced OS kill can leave isolated fixture
rows; do not truncate Media tables to clean them up. Generated object files and
preview evidence stay in ignored .tmp/media-album-demo for investigation.
The __demo routes exist only in this separate script, never in the Media image.

For gateway development use the existing web --mode gateway and verified TLS
proxy. Native releases require HTTPS EXPO_PUBLIC_API_BASE_URL ending /v1 and
EXPO_PUBLIC_API_MODE=gateway. Deployed Media keeps its existing Identity/Groups
adapter requirements and fails closed until the DevOps handoff. The worker
runs separately; the demonstration does not imply deployed handoff acceptance.

## Client privacy and lifecycle

Web thumbnails are fetched with bearer auth and rendered from temporary object
URLs, revoked on unmount. Downloads are explicitly fetched again with current
authorization. Navigating/logging out aborts pending downloads/uploads and late
responses cannot restore a protected album. Processing states, errors, empty
albums and retry controls remain visible and accessible.

Native opens the system image picker without requesting camera/microphone
permissions or reading EXIF. Thumbnails are memory-only data URLs. Save/share
fetches approved bytes into an app-cache file, opens the OS share sheet and
removes that file after the share finishes. Unmount/logout removes owned cache
files. Background pauses reads and hides previews; an already-open share sheet
retains its file until it finishes. OS permission/share-sheet/lifecycle behavior
still needs device acceptance. A photo deliberately saved/shared outside the
app cannot be revoked afterward; future server downloads can be denied.

## Important files

| File | Purpose |
| --- | --- |
| services/media/src/albums.ts | Stored policy, pagination, metadata and approved-only reads |
| services/media/src/routes.ts | Authentication, membership rechecks and content headers |
| services/media/migrations/005-album-pagination.sql | Group pagination index |
| packages/media-client/index.ts | Shared authenticated fetch/XHR, progress and retry keys |
| packages/media-client/useAlbum.ts | Request lifetime, processing polling and access-loss clearing |
| apps/web/features/Album.tsx | Browser selection, previews and explicit download |
| apps/web/src.tsx, style.css | Sign-in/group selection and responsive album layout |
| apps/mobile/features/photos/AlbumScreen.tsx | System picker, previews and save/share |
| apps/mobile/features/auth/controller.ts | Current session token and shared refresh without resurrection after logout |
| scripts/media-album-demo.ts | Separate loopback-only end-to-end fixture |
| tests/media-client.test.ts | Retry keys, grant-origin restrictions and authenticated content |
| tests/media-album-db.test.ts | Real SQL/content/member-removal proof |

The filesystem adapter now deletes the requested variant, preserving siblings;
A04 previously accepted variant keys but its remove method still targeted only
original. A regression test protects this fix. No unapproved content is exposed.

## Verification and remaining acceptance

Run pnpm check, pnpm media:test:db and pnpm media:integration.
Author-run local evidence on 21 December: 57 ordinary tests, 31 PostgreSQL tests,
web upload-to-ready plus EXIF-free WebP download, removal denial, confirmed server
logout, 1440 px desktop and 390 px responsive layout without horizontal overflow.
Gateway HTTPS/mTLS album/status reads and unapproved/original-content denial
also passed; the Media image built successfully. Android/Hermes export succeeded (626 modules); this is not an APK/device pass.
The local browser test used synthetic auth and a generated photo, with no page
errors. Browser connector timeouts were worked around with a fresh headless
Chrome process using its own temporary profile, never the user's session.
Screenshots and downloads remain ignored under .tmp/a05-*.

Independent review, hosted CI, deployed Identity/session/Groups/storage/Valkey
acceptance, RustFS provider execution and native picker/share/device evidence
remain pending. DevOps handoff and mobile testing are deferred by Mohan.
A05 depends on A01 PR #7, A03 PR #28 and A04's local implementation. Reconcile
those foundations before merging; nothing is pushed automatically.

References: [Expo image picker](https://docs.expo.dev/versions/latest/sdk/imagepicker/),
[Expo 58 filesystem](https://docs.expo.dev/versions/v58.0.0/sdk/filesystem/).

Full approved-photo previews are available through View photo on web/native.
The preview is fetched with current bearer authorization and released on close.
Web uses a modal dialog; native uses a modal with back/close handling. Native
preview interaction still needs the deferred device acceptance.

Review screenshots (synthetic illustrations and group data only):
[desktop](evidence/web-desktop.png) and [390 px web layout](evidence/web-responsive.png).
These are browser views, not native device screenshots.

PR preparation checked the current A01 review: PR #7 merged into release, not
main. A05 now includes its required X-CircleUp-Client: mobile auth header and
regression assertion. Both native and web currently use that in-memory bearer
transport; cookie-based web session integration is separate deployed acceptance.
A04 is PR #29. Reconcile release/A01 and the Media foundations before merge.
