# Admin service

Stores member reports and admin decisions about them, and the shared lists of places, regions and organizations. Port 8111, database `circleup_admin`.

| Setting | Meaning |
| --- | --- |
| `ADMIN_DATABASE_URL` | PostgreSQL connection. The service does not start without it |
| `MEMBER_JWT_*`, `MEMBER_IDENTITY_*` | The same login settings as every other service |

Apply the files in `migrations` in order before starting. The local app does this by itself.
`GET /v1/admin/totals/reports` returns the number of open reports for the admin dashboard.
An admin needs the global `reports`, `places` or `organizations` permission in Identity's grants file.

[Learning guide](../../learning/services/admin/README.md)
