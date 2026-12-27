# 12. Circles in organizations

[Previous](11-blocking-a-person.md) - [Index](README.md)

## Before and after

| Before | Now |
| --- | --- |
| Groups stored organization IDs but admins could not assign circles | Global or region-scoped group moderators can attach, move or detach a circle with a required reason |
| A move could change the effective age and size rules without checking members | Groups reads destination policy and asks Identity about every current member before saving |
| Admin organization metadata was not available to Groups | Groups asks an explicit, allowlisted Admin mTLS RPC for names and regions |

The migration adds the change audit and organization lookup index. The normal member routes and teacher tools do not gain access to these admin operations.

## Admin metadata boundary

Groups never opens the Admin database. Its OrganizationCatalog interface is filled by a private gRPC client in deployed service mode, or by the local launcher using the already-created Admin pool.

~~~ts
app.addHook('onReady', async () => {
  organizationRpc = await startOrganizationRpc(pool);
});
~~~

The Admin RPC starts only when ADMIN_ORGANIZATION_RPC_ENABLED=1. It requires mutual TLS and the Groups certificate fingerprint allowlist. If the RPC is disabled or Groups has no client settings, organization operations fail with 503. There is no HTTP or unauthenticated local fallback.

ListOrganizations uses pages of at most 100 rows. The Groups client follows page tokens and validates each id, name and two-letter region before exposing options to the Admin screen.

## Scope checks and the transaction

The verified admin token carries groups.moderate grants. A global grant covers every region. A regional admin needs grants for both the current group region and the destination organization region. Read-only students/options routes use groups.read grants.

Groups first checks the source region before asking Admin for destination metadata. It then locks the circle row, checks source and destination permission again, and takes the shared scoped-policy lock. That lock prevents the destination policy from changing while member compatibility is checked.

~~~ts
if (!permits(actor, 'groups.moderate', { type: 'region', id: group.region }) ||
    !permits(actor, 'groups.moderate', { type: 'region', id: destinationRegion })) {
  throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.moderate permission for source or destination region');
}


~~~

The actual policy query is:

~~~ts
    const { rows: [policy] } = await client.query<JoinPolicy>(
      `SELECT (p.settings->>'groupMin')::int AS min_size,
              (p.settings->>'joinAgeMin')::int AS min_age,
              (p.settings->>'joinAgeMax')::int AS max_age,
              (p.settings->>'groupMax')::int AS max_size, p.revision
       FROM group_effective_policy($1,$2) p`,
      [destinationRegion, organizationId],
    );
~~~

`await` pauses this request until PostgreSQL answers. `rows` is the returned
array; `[policy]` takes its first item. `<JoinPolicy>` tells TypeScript the
expected row shape, while the database and explicit validation still enforce
the actual rules. `$1` and `$2` are parameter slots, so region and organization
values cannot become SQL instructions. The shared transaction lock keeps the
policy stable until the member checks and assignment commit together.

The actual source uses parameterized SQL for the policy. It compares active member count to both groupMin and groupMax, then sends each current member id to the existing Identity eligibility client. Groups does not trust age from the Admin browser or from a caller. If any current member is too young, too old or Identity cannot answer, the move rolls back.

## Audit, retry and realtime

The request needs an Idempotency-Key and a reason. Groups prefixes the key with organization: before reusing admin_group_idempotency, so a key from a disable/restore request cannot collide with an organization move. The stored request hash includes the destination and reason. A repeated identical request returns its saved result; the same key with changed data returns 409.

In that same Groups database transaction, it updates organization_id and region, writes group_organization_audit, increments membership_revision, queues membership.changed with action organization_changed, and saves the idempotent response. A rollback therefore leaves none of those changes behind.

## School student list

The Admin list route returns only active members from school circles assigned to the organization. It filters the actual circle region against the caller's groups.read grants too, so an organization metadata change cannot expose circles from a region the admin cannot read. Identity supplies display names. The response contains only circle id/name and student id/display name: no email, birth date or location.

The list has a 5,000-student safety cap and reports truncated=true when more rows exist. It is a current roster view, not automated student tracking.

## Region metadata limitation

The organization region comes from Admin metadata at assignment time. Moving a circle updates the Groups region and organization together. A later direct change to organization metadata does not automatically move already-assigned circles; operators must review and reassign affected circles. The Admin organization editor currently changes names but not regions.

## Verification

CI includes positive assignment/idempotency coverage and negative source/destination permission, capacity and Identity age cases. The initial hosted run passed all nine Admin/organization assertions, but the organization suite failed in cleanup. The existing foreign key requires removing this suite's synthetic memberships before its circles:

```ts
await pool.query('DELETE FROM memberships WHERE group_id=ANY($1::uuid[])', [groupIds]);
await pool.query('DELETE FROM groups WHERE id=ANY($1::uuid[])', [groupIds]);
```

`groupIds` contains only circles created by this suite. Deleting the child rows first preserves the production foreign key and leaves other fixtures untouched. The routing regression also checks every `/admin/groups` operation against Groups port `8102`, including organization operations; Identity remains `8101` and other Admin operations remain `8111`. The corrected routing test passed locally (3 tests). Database verification runs in disposable hosted CI, without using an existing local database.

## Practice

1. Why does Groups use Identity for each existing member before applying a new organization policy?
2. Why does the Admin RPC return organization metadata but never people?
