# Shared Media client

See [MO-A05's run guide](../../services/media/album/README.md) and
[study notes](../../services/media/album/STUDY.md).
index.ts supplies authenticated JSON/content requests and progress-aware XHR
uploads with stable retry keys. useAlbum.ts owns polling, cancellation and
access-loss clearing. useReport.ts holds the report-a-photo box. Construct gateway paths from IDs; never follow a grant
URL to another origin or put bearer tokens in image URLs. A caller supplies a
current in-memory session token. Run pnpm check for transport/session tests.
