# Why the same organization could get two location policies

A UUID identifies an organization. The letters in a UUID can be uppercase or
lowercase. For example, these two spellings identify the same organization.

- `ABCDEF12-3456-4789-ABCD-123456789ABC`
- `abcdef12-3456-4789-abcd-123456789abc`

Location stores a policy key as text by joining `organization:` and the UUID.
Text comparison treats the spellings as different. An admin could disable
sharing using the first spelling. When Groups returned the second spelling,
Location could miss the restriction and use a global policy that allowed sharing.

## Follow a request

1. In `services/location/src/routes.ts`, the admin handler checks the scope
   and converts organization IDs to lowercase before saving or reading the key.
   A region such as `IN` stays uppercase.
2. When a member starts a share, Groups supplies the organization through
   CheckMembership. Location converts that ID to lowercase too.
3. The organization policy takes precedence over regional and global settings.
   If disabled, the member receives HTTP 403.
4. Disabling sharing also stops existing shares and removes their points and
   pins. The SQL comparison uses lower(org) for older rows. Re-enabling sharing
   requires a new share. A late point for the stopped share receives HTTP 409.

## Try the regression test

Follow the [Location setup](../services/location/README.md) first. With PostgreSQL
running and GROUPS_TEST_URL set to a disposable test database, run from the project root.

```powershell
pnpm exec vitest run tests/location.test.ts
```

Check that the test passed. A skipped test means the database URL was missing.
The test uses a temporary schema and the real Groups membership RPC. It disables
sharing using uppercase letters and reads the policy with both spellings.
Both reads must return the same lowercase ID and version. An edit using an
old version must fail. Before the fix the lowercase read returned HTTP 404.

## Upgrade an existing local database

Stop Location before applying migration 002. This updates existing policy keys
and clears shares and pins covered by a disabled organization. Historical audit
records keep their original spelling. If two keys would become identical, the
transaction stops. Keep Location offline and ask the policy owner to reconcile
the two versions before retrying. Never silently choose the more permissive row.
