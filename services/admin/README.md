# Admin service

Stores member reports, admin decisions about them, what admins did with reported photos, and the shared lists of places, regions and organizations. Port 8111, database `circleup_admin`.

| Setting | Meaning |
| --- | --- |
| `ADMIN_DATABASE_URL` | PostgreSQL connection. The service does not start without it |
| `MEMBER_JWT_*`, `MEMBER_IDENTITY_*` | The same login settings as every other service |
| `ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS` | SHA-256 fingerprints of Media's client certificate, separated by commas. Without it the private port stays closed and nobody can preview a photo |
| `ADMIN_PHOTO_PREVIEW_PORT` | Private gRPC port, 9111 by default |
| `ADMIN_PHOTO_PREVIEW_TLS_DIR` | Folder with `ca.pem`, `cert.pem` and `key.pem`, `/run/tls` by default |

## Photo removal worker

`pnpm admin:photos` (in the image: `node photo-removal-worker.mjs`) reads `media.events`. It adds each admin photo removal to the audit log and closes the open reports about that photo. It needs `ADMIN_DATABASE_URL` and `MEDIA_VALKEY_URL`, or `EVENTS_VALKEY_URL` when all services share one queue. `EVENTS_CA_FILE` gives the queue's CA.

Deployment order: apply migration 003, give every reader of `media.events` the new event contract, start this worker, then deploy Media and the admin page together, because a removal now needs a reason.

## Start

Apply the files in `migrations` in order before starting. The local app does this by itself.
`GET /v1/admin/totals/reports` returns the number of open reports for the admin dashboard.
An admin needs the global `reports`, `places` or `organizations` permission in Identity's grants file.

[Learning guide](../../learning/services/admin/README.md)

## Groups organization metadata RPC

The Groups-only OrganizationService is disabled unless ADMIN_ORGANIZATION_RPC_ENABLED=1. Configure ADMIN_ORGANIZATION_RPC_TLS_DIR, ADMIN_ORGANIZATION_RPC_PORT (default 9112), and ADMIN_ORGANIZATION_GROUPS_CLIENT_FINGERPRINTS. The RPC requires a client certificate and returns organization names and regions only; it never returns people. Groups independently fails closed when its target or client TLS directory is missing.
