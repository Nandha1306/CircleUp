# 03: Admin Groups Management (CU-084 / CU-090)

## Purpose
Admin Groups Management lets global and regional administrators list groups in their scope and **disable** or **restore** a group with a mandatory audit reason and idempotency key.

## How it works
1. **Dedicated permissions ([admin.ts](file:///C:/project/CircleUp/AdminGroups/packages/member-auth/admin.ts)):**
   `groups.read` and `groups.moderate` are separate from `groups` (policy editing) and only allow `global` or `region` scopes.
2. **Scoped listing & dynamic status ([admin-groups.ts](file:///C:/project/CircleUp/AdminGroups/services/groups/src/admin-groups.ts)):**
   `GET /v1/admin/groups` uses keyset pagination `(created_at, id)` and reuses the same dynamic status SQL as `group.repository.ts` (`'disabled'` when `is_disabled` is true, otherwise `'active'` or `'forming'` based on active member count and `group_effective_policy`).
3. **Transactional moderation ([008_admin_groups.sql](file:///C:/project/CircleUp/AdminGroups/services/groups/migrations/008_admin_groups.sql)):**
   `POST /v1/admin/groups/{groupId}/moderation` locks the group row with `SELECT ... FOR UPDATE`, checks regional permission, checks `admin_group_idempotency` (returning `409` on payload mismatch), updates `groups.is_disabled`, and writes `group_moderation_audit` in one transaction.
4. **Admin Portal ([Groups.tsx](file:///C:/project/CircleUp/AdminGroups/apps/admin/features/groups/Groups.tsx)):**
   Added as a separate `Group Moderation` tab in [src.tsx](file:///C:/project/CircleUp/AdminGroups/apps/admin/src.tsx) so the existing `Groups` policy editor remains untouched.

## Follow-up tasks (out of scope for this PR)
- Existing call termination and reconnect prevention.
- Existing Realtime subscription invalidation.
- Queued notification and reminder suppression without backlog replay.
- Active location-sharing termination, arrival alert suppression, and fresh consent after restoration.
- Coordinated durable group-change event contracts (`docs v2/valkey-events.schema.json`) and consumer integration.
