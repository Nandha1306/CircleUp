# 03 · Admin Groups management (CU-084 / CU-090)

Previous: [Stored currency in the membership RPC](../../groups/02-membership-currency.md) ·
[Groups service index](README.md) ·
Next: [Live policy recovery and invalidations](../realtime/12-policy-invalidation.md)

## Before and after

| Before | After |
| --- | --- |
| Admin users could edit service policies, but Groups had no scoped moderation screen. | A separate Admin Portal tab lists groups under global or regional `groups.read` grants and disables or restores groups under matching `groups.moderate` grants. |
| The list cursor converted PostgreSQL timestamps to JavaScript `Date` values. | The cursor keeps PostgreSQL's full six-digit microsecond precision, so keyset pagination does not skip rows with nearby creation times. |
| Group disable state had no admin reason or retry record. | Disable/restore, audit reason, and idempotency response commit in one database transaction. |

## Authorization and request flow

`groups.read` and `groups.moderate` are separate grants from the existing `groups`
policy grant. A global grant covers every region. A regional grant only covers
groups whose region matches. Organization grants are rejected for these admin
actions. The shared member-auth hook verifies the admin token and checks the
live session before Groups receives the verified `AdminActor`.

The list route calls `listAdminGroups`. It builds SQL conditions from the
verified grants, then returns a page of groups and an optional opaque cursor.
The moderation route calls `moderateAdminGroup`. That function locks one group
row, checks the region grant, and handles the write inside a transaction.

```ts
const scope = readRegionsForGrant(actor, 'groups.read');
if (!scope.global) {
  params.push(scope.regions);
  where.push(`UPPER(g.region) = ANY($${params.length}::text[])`);
}
```

`scope.global` is true only for a verified global grant. Otherwise the region
IDs go into a PostgreSQL array parameter. `$1`, `$2`, and similar placeholders
keep values separate from SQL text; the code never builds a query by pasting a
region into the string. `UPPER` makes the database comparison case-insensitive.

Both admin routes set `Cache-Control: no-store`, including rejected requests.
The responses contain scoped administrative data and should not be retained by
an HTTP cache.

## Cursor precision

PostgreSQL timestamps can store six fractional-second digits. JavaScript's
`Date` keeps only three milliseconds. If a page ends at `.123456` seconds,
calling `toISOString()` turns that cursor time into `.123Z`. The next-page SQL
compares `(created_at, id)` against that earlier value. Rows at `.123400` then
compare as newer than `.123Z` and are skipped, even though they sort after the
last row in the first page.

The query now formats the database timestamp directly as UTC text:

```ts
to_char(
  g.created_at AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
) AS "createdAt"
```

`AT TIME ZONE 'UTC'` selects a stable timezone. PostgreSQL's `US` format keeps
all six fractional digits. The returned value is a string, so the code passes
that exact string into the cursor rather than converting through `Date`:

```ts
params.push(cursor.createdAt, cursor.id);
where.push(
  `(g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
);
```

The database converts the exact UTC timestamp text back to `timestamptz` for
the tuple comparison. The UUID is the tie-breaker when two groups have the
same timestamp. The cursor decoder accepts only the expected six-digit UTC
format and bounds the encoded cursor length before parsing it.

## Disable and restore

`moderateAdminGroup` begins a transaction and runs `SELECT ... FOR UPDATE` on
the group row. The lock serializes concurrent moderation for that group. It
then checks the actor's regional permission and looks up the idempotency key.
The request hash includes both action and trimmed reason: an identical retry
returns the saved response, while reusing the key for a different request
returns `409`.

For a new request, one transaction updates `groups.is_disabled`, inserts the
audit row, and stores the idempotent response. Existing memberships, roles and
ownership are preserved. Restoring recomputes `active` or `forming` from the
current membership count and effective group policy.

Disabled status removes member access through the existing Groups membership
checks and blocks feature routes. The member group list still returns the group
with `status: 'disabled'`; this feature does not hide its card. Ongoing call
termination, active location cleanup, queued notification suppression, and
durable realtime invalidation require the separately planned event consumers.
This endpoint does not claim those flows are complete.

## Totals

`GET /v1/admin/totals/groups` counts circles by status with the same `groups.read`
permission. The status rule now lives once, in `GROUP_STATUS`, so the list and the
totals cannot disagree. See [the dashboard lesson](../admin/03-dashboard.md).

## Verify

The real PostgreSQL regression seeds three groups with the same explicit
microsecond timestamp, requests one row per page, and checks that every seeded
ID appears exactly once. Before the precision fix, the next-page query returned
only the first group. After the fix, all six Admin Groups database tests pass.

```powershell
$env:DATABASE_URL = 'postgres://...'
$env:GROUPS_DB_TEST = '1'
pnpm exec vitest run tests/admin-groups-db.test.ts tests/admin-groups.test.ts
```

The dedicated disposable test database must have Groups migrations `001` to
`008` applied. Do not point the command at a developer or production database.

## Follow-up boundary

- Existing call termination and reconnect prevention.
- Existing Realtime subscription invalidation.
- Queued notification and reminder suppression without backlog replay.
- Active location-sharing termination, arrival-alert suppression, and fresh consent after restoration.
- Durable `group.disabled` / `group.restored` event contracts and consumer integration.
