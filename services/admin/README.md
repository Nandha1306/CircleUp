# Admin service

Stores member reports and admin decisions about them. Port 8111, database `circleup_admin`.

| Setting | Meaning |
| --- | --- |
| `ADMIN_DATABASE_URL` | PostgreSQL connection. The service does not start without it |
| `MEMBER_JWT_*`, `MEMBER_IDENTITY_*` | The same login settings as every other service |

Apply `migrations/001_reports.sql` before starting. The local app does this by itself.
An admin needs the global `reports` permission in Identity's grants file.

[Learning guide](../../learning/services/admin/README.md)
