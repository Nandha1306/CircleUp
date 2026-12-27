# Admin service

Stores member reports and admin decisions about them, and the shared lists of places, regions and organizations. Port 8111, database `circleup_admin`.

| Setting | Meaning |
| --- | --- |
| `ADMIN_DATABASE_URL` | PostgreSQL connection. The service does not start without it |
| `MEMBER_JWT_*`, `MEMBER_IDENTITY_*` | The same login settings as every other service |

Apply the files in `migrations` in order before starting. The local app does this by itself.
An admin needs the global `reports`, `places` or `organizations` permission in Identity's grants file.

[Learning guide](../../learning/services/admin/README.md)

## Groups organization metadata RPC

The Groups-only OrganizationService is disabled unless ADMIN_ORGANIZATION_RPC_ENABLED=1. Configure ADMIN_ORGANIZATION_RPC_TLS_DIR, ADMIN_ORGANIZATION_RPC_PORT (default 9112), and ADMIN_ORGANIZATION_GROUPS_CLIENT_FINGERPRINTS. The RPC requires a client certificate and returns organization names and regions only; it never returns people. Groups independently fails closed when its target or client TLS directory is missing.
