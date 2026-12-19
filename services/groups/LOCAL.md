# Groups development and PR #1

This work targets PA-A01 through PA-A04 on the uploaded feat/pv-01-group-foundation snapshot a484b0b. Keep PR #1 open. Reconciled against main 36b9c01. Keep the original stash until review is complete.

## Run locally

Use Node 24, pnpm 10.28.2 and PostgreSQL. From the repository root, install with `pnpm install --frozen-lockfile`. Set DATABASE_URL to an isolated development database. Apply migrations once, skipping any already applied migrations. Use a separate test database URL with schema creation rights for the integration test.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/groups/migrations/001_group_foundation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/groups/migrations/002_invites.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f services/groups/migrations/003_policy_version.sql
GROUPS_TEST_URL="$DATABASE_URL" pnpm check
pnpm dev groups
```

The integration test uses a fresh random schema and drops only that schema. Without GROUPS_TEST_URL the PostgreSQL test skips. Check /healthz and /readyz on port 8102. Local CheckMembership runs on 9102. Run pnpm web in another terminal. For Android use adb reverse tcp:8102 tcp:8102 and pnpm mobile with a development build.

## Demonstrate the flow

Create a group as User 1. Create an invitation for user2@example.test, copy the invitation field, switch to User 3 and verify denial. Switch to User 2, paste, preview and accept. Refresh as User 1. Transfer ownership to User 2 and leave. Also test a phone invite with +12025550103 for User 3. A blank contact creates a one-use bearer link. Share it privately. Email and phone are bound to fixture contacts and have no delivery provider. Links expire after 24 hours.

Local Bearer tokens local-1 through local-4 select fixed identities. User 1 is the fixture administrator. User 4 tests age denial. Read GET /v1/admin/policies/groups?scopeType=global. PUT the returned scope and values (groupMin, groupMax, joinAgeMin, joinAgeMax) with expectedVersion set to the returned version and a reason. A stale write returns 409. Only global scope is enabled locally. Provisional defaults are 3, 20, 18 and 120. Confirm with the team. The feature screens and REST handlers are development-only. Never enable fixtures in production.

## Remaining integration

Reconcile main's gateway, verified Identity claims, eligibility service, scoped admin policy and RPC authentication. Confirm token handling, idempotency keys for writes, notifications and delivery. Validate the web and Android flows on devices. Verify the production mTLS setup and apply migrations before expecting readiness. Run hosted CI and request MOHANKUMARM11 for review. Leave acceptance pending until verified.

## Code and troubleshooting

The shared panel in packages/groups-ui calls the REST handlers in routes.ts and actions.ts. Each approval locks the group before checking capacity. The partial unique owner index requires demoting the old owner first, within the same transaction. An invalid transfer rolls back both changes. membership.ts reads the current revision and role for CheckMembership. db.ts probes the schema and policy. A 503 from /readyz means to check DATABASE_URL and migrations 001 through 003. The gateway transport test uses its own echo fixtures and cannot prove application readiness. The gateway development Compose file supplies no Groups database by default.

For a new policy field, add a migration, map the field in policyView and update both validation and the integration test. Database-backed tests run with GROUPS_TEST_URL in CI. The skipped test count should be zero.

## PA-A03 · CheckJoinEligibility

The Groups demo uses synthetic accounts. Without GROUPS_IDENTITY_TARGET the demo checks the fixture age locally. Before testing with Identity, agree on synthetic user IDs and the policy time zone with the Identity owner. Supply the following variables only to the Groups service process.

- GROUPS_IDENTITY_TARGET is the Identity gRPC host and port. Use a hostname covered by its certificate.
- GROUPS_IDENTITY_TLS_DIR contains ca.pem, cert.pem and key.pem for an authorized Groups client with clientAuth usage. Keep keys outside the repository. The existing gateway setup issues a server-only Groups certificate.
- GROUPS_POLICY_TIME_ZONE is the agreed IANA time zone for the global policy.

The checker shares one client for the service lifetime. It sends the user ID, age limits, time zone and policy revision. A denial returns 403. Failure, a stale revision or a 1.2-second deadline returns 503. The transaction rolls back and leaves the invite available until expiry. Existing membership remains intact. A retry of an already accepted invite does not call Identity again.

Run pnpm check with GROUPS_TEST_URL in a separate terminal without Identity overrides. The transport test uses a loopback stand-in. This change does not enable production REST routes, implement login, or send notifications.
