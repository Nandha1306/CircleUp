# Shared Media client

See [MO-A05's run guide](../../services/media/album/README.md) and
[study notes](../../services/media/album/STUDY.md).
index.ts supplies authenticated JSON/content requests and progress-aware XHR
uploads with stable retry keys. useAlbum.ts owns polling, cancellation and
access-loss clearing. useReport.ts holds the report-a-photo box. Construct gateway paths from IDs; never follow a grant
URL to another origin or put bearer tokens in image URLs. A caller supplies a
current in-memory session token. Run pnpm check for transport/session tests.

## Upload queue and closed albums

useAlbum keeps a list of chosen files and uploadQueue.ts sends them one at a time. A failed file is
marked and can be tried again with the same retry keys; a 401, 403 or 404 stops the whole list. A 404
means the member is no longer in the circle and a 403 means photos are turned off (`lost`). A missing
single photo asks for the list again before deciding which of the two happened.

Not shown yet because the server does not send it: uploader name and upload time on a photo, photo
counts per folder, storage used, and uploading straight into a folder.
