# Groups development and PR #1

This work targets PA-A01 through PA-A04 on the uploaded feat/pv-01-group-foundation snapshot a484b0b. Keep PR #1 open. This snapshot contains no Git history or current main.

## Run locally

Use Node 24, pnpm 10.28.2 and PostgreSQL. From the repository root, install with `pnpm install --frozen-lockfile`. Set DATABASE_URL to an isolated development database. Apply migrations once, skipping 001 if already applied. Use a separate test database URL with schema creation rights for the integration test.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/groups/migrations/001_group_foundation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/groups/migrations/002_invites.sql
GROUPS_TEST_URL="$DATABASE_URL" pnpm check
pnpm dev groups
```

The integration test uses a fresh random schema and drops only that schema. Without GROUPS_TEST_URL the PostgreSQL test skips. Check /healthz and /readyz on port 8102. Local CheckMembership runs on 9102. Run pnpm web in another terminal. For Android use adb reverse tcp:8102 tcp:8102 and pnpm mobile with a development build.

## Demonstrate the flow

Create a group as User 1. Create an invitation for user2@example.test, copy the invitation field, switch to User 3 and verify denial. Switch to User 2, paste, preview and accept. Refresh as User 1. Transfer ownership to User 2 and leave. Also test a phone invite with +12025550103 for User 3. A blank contact creates a one-use bearer link. Share it privately. Email and phone are bound to fixture contacts and have no delivery provider. Links expire after 24 hours.

Local Bearer tokens local-1 through local-4 select fixed identities. User 1 is the fixture administrator. User 4 tests age denial. Local PUT /v1/admin/policies/groups accepts min_size, max_size, min_age and max_age. Provisional defaults are 3, 20, 18 and 120. Confirm with the team. The feature screens and REST handlers are development-only. Never enable fixtures in production.

## Remaining integration

Reconcile main's gateway, verified Identity claims, eligibility service, scoped admin policy and RPC authentication. Confirm token handling, idempotency keys for writes, notifications and delivery. Validate the web and Android flows on devices. Verify the production mTLS setup and apply migrations before expecting readiness. Run hosted CI and request MOHANKUMARM11 for review. Leave acceptance pending until verified.
