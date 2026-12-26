# 16 — Teacher accounts

[Previous: parent-linking screens](15-parent-linking-screens.md) · [Next: user access and suspension](17-admin-users.md) · [Course index](README.md)

APP-US-005 (first part) lets a global Identity administrator mark an adult CircleUp account as a teacher by email, and undo it. Each member's own profile now reports `teacher: true` or `false`. No member can grant teacher status to themselves.

Source: [migration 007](../../../services/identity/migrations/007_teachers.sql), [teacher service](../../../services/identity/src/teachers.ts), [Identity routes](../../../services/identity/src/routes.ts), [profile repository](../../../services/identity/src/profile-repository.ts), [admin Teachers screen](../../../apps/admin/features/teachers/Teachers.tsx), [admin route tests](../../../tests/identity-teachers-http.test.ts), and [database tests](../../../tests/identity-teachers-db.test.ts).

## Before and after

| Area | Before | After |
| --- | --- | --- |
| Database | No teacher table or audit history | `identity.teachers` stores current teachers; `identity.teacher_changes` records each real grant or removal |
| Member profile (`GET`/`PATCH /v1/auth/profile`) | Returned id, email, display name, region and `dateOfBirthLocked` | Also returns `teacher` (`true` or `false`), computed directly from `identity.teachers` |
| Admin API | Only policy endpoints existed under `/v1/admin` | `GET /v1/admin/teachers` lists current teachers; `PUT /v1/admin/teachers` grants or removes teacher status |
| Admin web app | No Teachers page | New `Teachers` tab after `Identity` lets admins load, grant and remove teachers |
| Self-service | Not allowed | Still not allowed: `PATCH /v1/auth/profile` rejects unknown properties such as `teacher` |

## Database tables and audit history

In [007_teachers.sql](../../../services/identity/migrations/007_teachers.sql), current state and history live in two separate tables:

```sql
CREATE TABLE identity.teachers (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.teacher_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('GRANTED', 'REMOVED')),
  request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teacher_changes_account ON identity.teacher_changes(account_id, created_at);
```

- `account_id uuid PRIMARY KEY` means each account can have at most one row in `identity.teachers`.
- `REFERENCES identity.accounts(id) ON DELETE CASCADE` automatically cleans up rows if an account is deleted.
- `CHECK (action IN ('GRANTED', 'REMOVED'))` enforces valid history values in PostgreSQL itself, not only in TypeScript.
- `migrateIdentity` runs `007_teachers.sql` inside its own transaction, which is why the SQL file has no `BEGIN`/`COMMIT`.

## Why repeats are safe

In [teachers.ts](../../../services/identity/src/teachers.ts), `set()` wraps the whole change in one database transaction and locks the target account row first:

```ts
const account = (
  await client.query<LockedAccount>(
    `SELECT id, email, display_name AS "displayName", date_of_birth::text AS "dateOfBirth"
     FROM identity.accounts
     WHERE email = $1
     FOR UPDATE`,
    [normalizedEmail],
  )
).rows[0];

if (!account) {
  throw new IdentityError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
}

if (teacher && !isAdult(account.dateOfBirth, this.now())) {
  throw new IdentityError(409, 'ADULT_REQUIRED', 'A teacher must be 18 or older');
}
```

- In TypeScript, `private readonly pool: Pool` stores `pool` on the class instance and prevents reassigning it. `now: () => number = Date.now` is a default parameter so tests can pass a fake clock.
- `FOR UPDATE` locks that account row until `COMMIT` or `ROLLBACK`. If two admins click **Make teacher** at the exact same moment, the second query waits until the first finishes.
- `date_of_birth::text` converts PostgreSQL's `date` into a `'YYYY-MM-DD'` string for `isAdult()`. The returned object only copies `id`, `email`, `displayName` and `teacher`, so the birth date never leaves `TeacherService`.
- Removing teacher status (`teacher === false`) skips the `isAdult` check, so removal is allowed at any age.

Next, it writes the audit row only when the row actually changes:

```ts
if (teacher) {
  const inserted = await client.query(
    `INSERT INTO identity.teachers (account_id, granted_by)
     VALUES ($1, $2)
     ON CONFLICT (account_id) DO NOTHING`,
    [account.id, adminId],
  );

  if (inserted.rowCount) {
    await client.query(
      `INSERT INTO identity.teacher_changes (account_id, admin_id, action, request_id)
       VALUES ($1, $2, 'GRANTED', $3)`,
      [account.id, adminId, requestId],
    );
  }
} else {
  const deleted = await client.query(
    'DELETE FROM identity.teachers WHERE account_id = $1',
    [account.id],
  );

  if (deleted.rowCount) {
    await client.query(
      `INSERT INTO identity.teacher_changes (account_id, admin_id, action, request_id)
       VALUES ($1, $2, 'REMOVED', $3)`,
      [account.id, adminId, requestId],
    );
  }
}
```

Trace a concrete example with `ana@example.test` (born `1990-01-01`):
1. First grant: `INSERT ... ON CONFLICT DO NOTHING` inserts 1 row (`rowCount === 1`), so one `GRANTED` row is added to `identity.teacher_changes`.
2. Second grant (or a racing grant): `ON CONFLICT DO NOTHING` skips inserting (`rowCount === 0`), so no second `GRANTED` row is written.
3. First remove: `DELETE` removes 1 row (`rowCount === 1`), so one `REMOVED` row is added.
4. Second remove: `DELETE` matches 0 rows (`rowCount === 0`), so no second `REMOVED` row is written.

If anything throws between `BEGIN` and `COMMIT`, the `catch` block runs `ROLLBACK`, and `finally` releases the pooled connection so the connection is never leaked.

## Why the admin check runs before the account lookup

In [routes.ts](../../../services/identity/src/routes.ts), both teacher routes call `teacherAdmin(request)` before touching `teachers.list()` or `teachers.set()`:

```ts
/** Read and check the bearer token from an admin request. */
function adminToken(request: FastifyRequest): string {
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];

  if (!token || token.length > 8192) {
    throw new IdentityError(401, 'ADMIN_REQUIRED', 'Admin access required');
  }

  return token;
}

/** Require a global Identity admin and the teacher service. */
async function teacherAdmin(request: FastifyRequest) {
  if (!dependencies?.admin || !dependencies.teachers) {
    throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Teachers unavailable');
  }

  const adminId = await dependencies.admin.authorize(adminToken(request), { type: 'global' });

  return { adminId, teachers: dependencies.teachers };
}
```

- Checking dependencies first returns `503` when the server is missing `admin` or `teachers`.
- Extracting `adminToken` reuses the exact same Bearer parsing as `policyAdmin`, so there is one place to maintain header validation.
- Passing `{ type: 'global' }` means a region-only or organization-only admin receives `403` and `teachers.set()` is never called. That stops unauthorized callers from probing which emails have CircleUp accounts (`404` vs `200`/`409`).
- Both routes also get `Cache-Control: no-store` from the `onRequest` hook so responses (including errors) are not cached.

Fastify coerces types by default (for example turning the string `"true"` into boolean `true`). In `PUT /v1/admin/teachers`, `preValidation` checks the raw JSON body before schema coercion:

```ts
preValidation: async request => {
  assertProperties(request.body, ['email', 'teacher']);

  const body = request.body as Record<string, unknown> | null | undefined;

  if (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    typeof body.teacher !== 'boolean'
  ) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'teacher must be a boolean');
  }
},
```

- `assertProperties` rejects unexpected keys such as `{ email: 'ana@example.test', teacher: true, extra: 1 }`.
- `typeof body.teacher !== 'boolean'` rejects `"true"` or `1` with `400 INVALID_REQUEST`.

## Reading `teacher` on the member profile

In [profile-repository.ts](../../../services/identity/src/profile-repository.ts), the shared `publicColumns` string computes `teacher` directly from `identity.teachers`:

```ts
const publicColumns = `id, email, display_name AS "displayName", region, true AS "dateOfBirthLocked",
  EXISTS (SELECT 1 FROM identity.teachers t WHERE t.account_id = accounts.id) AS teacher`;
```

- `EXISTS (...)` returns a PostgreSQL boolean (`true` if a row exists, `false` otherwise).
- Because both `find()` (`SELECT`) and `rename()` (`UPDATE ... RETURNING`) use `publicColumns`, renaming a teacher keeps `teacher: true` in the response.
- In [profile.ts](../../../services/identity/src/profile.ts) and [session.ts](../../../packages/member-ui/session.ts), `MemberProfile` now requires `teacher: boolean`.

## Try it in the local admin app

1. Start the local stack and admin web app so the admin UI is available at `http://localhost:5174` (with an admin account holding a global `identity` grant in the local grants file).
2. Sign in and elevate to admin using your TOTP code.
3. Open the **Teachers** tab (right after **Identity**).
4. Click **Load teachers** to fetch the current list from `GET /v1/admin/teachers`.
5. Enter an adult account email and click **Make teacher** to call `PUT /v1/admin/teachers` with `{ email, teacher: true }`.
6. Click **Remove teacher**, then **Confirm remove teacher** to revoke access and reload the list.

The screen shows `"No CircleUp account uses this email."` for `404` and `"A teacher must be 18 or older."` for `409`. On `401` or `403`, it clears the displayed list.

## Current limits

- School roster classes and the teacher **Classes** screen are documented in [Groups lesson 07](../../groups/07-teacher-classes.md).
- Authorization uses the existing global `identity` admin grant; there is no separate teacher-manager permission yet.
- `list()` returns at most 200 teachers without pagination.
- `emailKey()` trims surrounding whitespace and lowercases the domain part after `@`, keeping the local part before `@` as written.
- Tests (`tests/identity-teachers-http.test.ts`, `tests/identity-teachers-db.test.ts`, and updated profile fixtures) were added, and `tests/identity-teachers-db.test.ts` was added to the `identity-db` job in `.github/workflows/ci.yml`. They passed locally on 25 December 2026, including the database cases on PostgreSQL 16. The Teachers page has not been tried in a browser yet.

## Practice

Exercise: Look at `apps/admin/features/teachers/Teachers.tsx` and trace what happens if the admin clicks **Make teacher** for an email that returns `409`, then clicks **Load teachers**. What text appears in `role="status"` at each step?

Interview questions:
1. Why do we lock the `identity.accounts` row with `FOR UPDATE` before checking `identity.teachers` and writing `identity.teacher_changes`?
2. Why does `PUT /v1/admin/teachers` check `typeof body.teacher !== 'boolean'` inside `preValidation` instead of relying only on Fastify's JSON schema?

[Previous: parent-linking screens](15-parent-linking-screens.md) · [Next: user access and suspension](17-admin-users.md) · [Course index](README.md)
