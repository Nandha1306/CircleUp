# 07 · Teacher classes and school roster

Previous: [Real member names](06-real-member-names.md) · [Index](README.md)

Tasks: APP-US-011 (teacher dashboard) and APP-US-019 (school roster). Teachers are managed by global Identity admins in `identity.teachers` (see [Identity lesson 16](../services/identity/16-teacher-accounts.md)).

## Before and after

| Before | Now |
| --- | --- |
| Every circle created from a roster was an ordinary circle | If the creator is a teacher right now, `groups.is_school` is set to `true` |
| No screen showed which roster recipients joined or were still waiting | `GET /v1/groups/classes` and the **Classes** screen show each owned school class and every invited email's status |
| Identity's `ProfileService` only answered `ListDisplayNames` | `ProfileService` also answers `CheckTeacher` over the same private mTLS RPC connection |
| Re-inviting an expired, declined or left student meant opening the circle manually | The Classes screen adds a **New invitation for `<email>`** button that creates a fresh email-bound link |

Non-teachers still use **Create group from roster** exactly as before and get an ordinary circle (`is_school = false`).

## Why Groups asks Identity every time

Identity owns the `identity.teachers` table; Groups owns `groups` and `group_invites`. Groups does **not** copy teacher status into its own database.

On both `POST /v1/groups/roster` and `GET /v1/groups/classes`, Groups asks Identity's private gRPC method `ProfileService.CheckTeacher`.

In [internal.proto](../../docs%20v2/internal.proto):

```proto
message CheckTeacherRequest {
  string user_id = 1;
}

message TeacherStatus {
  // Always sent. Absent means an older Identity, so callers must not assume false.
  optional bool teacher = 1;
}
```

- `optional bool` matters in proto3: with default `proto-loader` settings (`defaults: false`), a plain `bool` set to `false` is omitted on the wire and arrives as `undefined`. Marking it `optional` keeps `false` distinct from a missing field.
- In [eligibility.ts](../../services/groups/src/eligibility.ts), `identityTeacher` shares the same `ProfileService` client as `identityNames` (no second connection), waits at most 1,200 ms, and throws `503` if the call fails or `result.teacher === undefined`.
- Asking every time means granting or removing teacher status takes effect on the very next request—no stale copy can grant access after an admin removes a teacher.

In [profile-repository.ts](../../services/identity/src/profile-repository.ts), Identity checks the table with `EXISTS`:

```ts
async isTeacher(accountId: string): Promise<boolean> {
  const result = await this.pool.query<{ teacher: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM identity.teachers WHERE account_id = $1) AS teacher',
    [accountId],
  );

  return result.rows[0]?.teacher === true;
}
```

- `EXISTS (...)` returns `true` if a row exists and `false` otherwise.
- In [server.ts](../../services/identity/src/eligibility/server.ts), `CheckTeacher` runs through `guarded()`, so only authorized service certificates can call it and only valid UUIDs reach PostgreSQL.

## Storing school classes

Migration [007_school_groups.sql](../../services/groups/migrations/007_school_groups.sql) adds a boolean flag and an index for looking up invitations by group:

```sql
BEGIN;
-- Mark circles created by a teacher from an email roster as school classes.
ALTER TABLE groups ADD COLUMN is_school boolean NOT NULL DEFAULT false;
CREATE INDEX idx_group_invites_group_id ON group_invites(group_id);
COMMIT;
```

In [roster.repository.ts](../../services/groups/src/repositories/roster.repository.ts), `createRosterGroup` accepts an optional fourth argument `school = false`:

```ts
export async function createRosterGroup(
  name: string,
  roster: string,
  owner: { id: string; email: string },
  school = false,
)
```

TypeScript syntax note: `school = false` means callers that omit the fourth argument automatically pass `false`. The returned object stays unchanged.

## Moving the roster route and adding `GET /v1/groups/classes`

Both routes now live in [classes.ts](../../services/groups/src/classes.ts) inside `classRoutes(app, options)`, registered from [actions.ts](../../services/groups/src/actions.ts) using the single `identityClients(app)` call.

```ts
const user = options.actor(request);
// Ask Identity on every request so a teacher grant or removal takes effect immediately.
const school = await options.teacher(user.id);
const result = await createRosterGroup(request.body.name, request.body.roster, user, school);

return reply.header('Cache-Control', 'no-store').code(201).send(result);
```

- `POST /v1/groups/roster` keeps the same schema and response shape, but now stores `is_school` from Identity's live answer.
- `GET /v1/groups/classes` calls `fail(403)` if `options.teacher(user.id)` is `false`, and selects only active school classes where the caller is the active owner (`WHERE g.is_school AND NOT g.is_disabled AND owner.user_id = $1`, newest first, `LIMIT 50`). Like every successful Groups `GET`, `installSnapshotValidators` sends `Cache-Control: private, no-cache` with an `ETag` (`private`: only this browser may keep it; `no-cache`: it must check with the server first). `POST /v1/groups/roster` keeps `Cache-Control: no-store` because it returns invitation links.
- `status` and `memberCount` use the same `group_effective_policy` `CASE` rule and active membership count as `listGroups` in [group.repository.ts](../../services/groups/src/repositories/group.repository.ts).

## How one student's status is decided

Groups fetches all students for all returned classes in **one** parameterised SQL query using three CTEs (`WITH` subqueries):

1. `latest_invite`: picks one row per `(group_id, recipient)` email using `DISTINCT ON` ordered by `expires_at DESC, id DESC`.
2. `active_member`: finds an active membership for **any** account that accepted an email invite for that recipient in that group.
3. `latest_approval`: picks the newest `group_join_approvals` row per `(group_id, user_id)` ordered by `created_at DESC, id DESC`.

Then one `CASE` expression decides the status in strict order:

```sql
CASE
  WHEN am.user_id IS NOT NULL THEN 'joined'
  WHEN li.decision IS NULL AND li.expires_at > now() THEN 'invited'
  WHEN li.decision IS NULL THEN 'expired'
  WHEN li.decision = 'decline' THEN 'declined'
  WHEN la.status = 'pending' AND la.expires_at > now() THEN 'waiting_for_parent'
  WHEN la.status = 'declined'
    AND (lm.user_id IS NULL OR la.created_at >= lm.updated_at) THEN 'declined'
  WHEN (la.status = 'expired' OR (la.status = 'pending' AND la.expires_at <= now()))
    AND (lm.user_id IS NULL OR la.created_at >= lm.updated_at) THEN 'expired'
  WHEN lm.user_id IS NOT NULL THEN 'left'
  ELSE 'expired'
END AS status
```

Concrete example — trace Maya (`maya@example.org`):
1. Day 1: teacher creates Class A. Maya has one unanswered invite expiring in 24 hours → `invited`.
2. Day 2: Maya accepts, and Identity says she is under 18. A `group_join_approvals` row is inserted with `status = 'pending'` and a 7-day expiry → `waiting_for_parent`.
3. Day 3: Maya's parent approves and Maya becomes an active member → `joined`. Now Groups also calls `options.names(...)` for Maya's `user_id` and returns her `displayName` (never her `userId`, birth date or parent).
4. Day 4: Maya leaves Class A (`memberships.status = 'left'`). `am.user_id` is now `NULL`, `lm.user_id` is not `NULL`, and her approval is `'approved'` → `left`.
5. Day 5: teacher clicks **New invitation for maya@example.org**. A new unanswered invite is inserted expiring in 24 hours. `latest_invite` picks the new row → `invited`.
6. If instead Maya had stayed an active member and a newer declined invite existed for `maya@example.org`, `active_member` still matches the earlier accepted invite → `joined` always wins.

If `options.names` fails, `classes.ts` logs a warning without ids or names and still returns the list with `displayName` omitted (just like the member list in [actions.ts](../../services/groups/src/actions.ts)).

## The Classes screen

[classes-api.ts](../../packages/groups-ui/classes-api.ts) and [Classes.tsx](../../packages/groups-ui/Classes.tsx) follow `family-api.ts` and `Family.tsx`:

- Injected `Button` and `Line` components so web and mobile share the same logic.
- `studentStatusText()` turns API values into readable labels: `Joined`, `Invited`, `Waiting for a parent`, `Invitation expired`, `Declined`, `Left`.
- For `expired`, `declined` and `left` students, **New invitation for `<email>`** calls `POST /v1/groups/{groupId}/invites` with `{ channel: 'email', email }`, builds the full URL via `inviteLink(link, webOrigin)`, stores it in component state so the reload after creation does not clear it, and reminds the teacher that no email is sent.
- A `current` flag inside `useEffect` stops a slow response from overwriting a newer render.
- When `embedded` (mobile, under **Groups**), the component renders nothing while loading, on error, when empty, or on `403`, matching `Family.tsx`. The standalone web **Classes** tab shows `"Only teachers have classes. Ask an administrator to mark your account as a teacher."` on `403`.
- [Workspace.tsx](../../packages/browser/Workspace.tsx) unmounts `Classes` when you switch tabs so each visit reloads fresh data.

## Try it locally

1. Apply migration `007_school_groups.sql` (`pnpm groups:migrate` or run the SQL files in order on a disposable database).
2. In local demo mode (`CIRCLEUP_LOCAL=1`, without `GROUPS_IDENTITY_TARGET`), user `1` is treated as a teacher (`userId.startsWith('1')`) and users `2`–`4` are not.
3. As user `1`, open **My circles**, paste emails under **Create group from roster**, preview, and confirm.
4. Open the **Classes** tab on web (or scroll below **Family** on mobile) to see the class summary and each student's status.
5. With a real Identity service, mark an adult account as a teacher in the admin **Teachers** tab, then repeat steps 3–4.

To inspect the contract, see `GET /groups/classes` and `POST /groups/roster` in [openapi.json](../../docs%20v2/openapi.json).

## Limits

- Invitation links last **24 hours** (the existing `group_invites` default).
- **No email is sent.** The teacher copies and shares each link manually.
- The **circle size limit** (`groupMax` from `group_effective_policy`) applies to roster creation, including the teacher as owner.
- **Removing teacher status** hides the Classes screen (`403`) on the next request, but **keeps the circle** and its memberships.
- Classes shows only school classes where the caller is the active owner (`LIMIT 50`), without pagination.
- A teacher never sees birth dates, parent links or student user ids.
- If Identity's display-name lookup fails, joined students are shown by email only.
- Automated tests were added in [teacher-classes-db.test.ts](../../tests/teacher-classes-db.test.ts), [classes-ui.test.ts](../../tests/classes-ui.test.ts), [eligibility.test.ts](../../services/groups/src/eligibility.test.ts), and [identity-guardians-db.test.ts](../../tests/identity-guardians-db.test.ts), and passed locally on 25 December 2026, including the PostgreSQL cases. The Classes screen has not been tried in a browser or on a phone yet.

## Practice

Exercise: Look at `classes.ts` and add a new student status if you wanted to distinguish `removed` from `left`. Which SQL branch, OpenAPI enum, TypeScript type and label entry would change?

Interview questions:
1. Why does `TeacherStatus.teacher` use `optional bool` in `internal.proto` instead of a plain `bool`?
2. Why does `classes.ts` check `active_member` across all accepted invitations for a recipient instead of only checking `latest_invite.decided_by`?
