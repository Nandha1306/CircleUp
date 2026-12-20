# Local Location service (PA-A05)

Use synthetic data only. Run from the repository root with the release Node and pnpm versions.
The local server listens on 127.0.0.1:8105. It reads the OpenAPI request schemas
and calls Groups CheckMembership on loopback port 9102 (override with LOCATION_GROUPS_PORT).
Keep pnpm dev groups running with its own database. Use a separate database for Location.

## Setup in PowerShell

For a fresh local database on the existing development Postgres container, run once.
Skip createdb if the database exists. Apply migration 001 only once.
For an existing database with 001 already installed, stop Location and run only the 002 command below. See the [organization policy guide](../../learning/PA-A05-location-policy.md) for conflict handling.

```powershell
docker start circleup-groups-db
docker exec circleup-groups-db createdb -U groups_user circleup_location
Get-Content -Raw services/location/migrations/001_location.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
Get-Content -Raw services/location/migrations/002_organization_scope.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
```

In a new terminal run the service. This example reuses the local development role.
Use separate least-privilege roles before deployment.

```powershell
$env:PGPASSWORD = docker exec circleup-groups-db printenv POSTGRES_PASSWORD
$env:LOCATION_DATABASE_URL = 'postgresql://groups_user@127.0.0.1:5432/circleup_location'
pnpm dev location
```

Check /readyz with curl.exe on port 8105. A 503 can indicate missing tables or a missing URL.
Readiness checks storage only. Requests also require a working membership RPC.
Use Bearer local-1 through local-4 as in Groups. An active group must meet its minimum size.
POST /v1/groups/{groupId}/location/shares with durationSeconds 60 to 900 by default.
Send a new Idempotency-Key (16 to 512 characters) on POST and policy PUT. Reuse it only
for the same payload. PUT /shares/{shareId}/point under the location path with latitude,
longitude, capturedAt and increasing sequence. DELETE /shares/{shareId} always allows
the sharer to stop, even during RPC failure. GET the location path for a snapshot.
POST /pins accepts latitude, longitude and optional label.

The local admin fixture Bearer local-admin can edit all scopes at /v1/admin/policies/location.
GET with scopeType=global or specify region or organization and scopeId. PUT requires
scope, expectedVersion, values and reason. New overrides use v0. Global starts at v1.
Full policy objects override broader scopes. Duration changes apply to new shares.
Disabling a scope stops affected shares and removes pins in the same transaction
as the policy, audit and outbox writes. Only local fixtures are supported.

## Verification and limits

Set GROUPS_TEST_URL to a disposable Postgres test database with schema creation rights.
Run pnpm check. tests/location.test.ts creates a random isolated schema, starts
a real Groups RPC on an ephemeral port, tests Fastify routes and drops the schema.
Without this variable the database tests skip.

The point transaction locks its share before checking sequence and stop state.
The latest point uses an unlogged PostgreSQL table with a local 60 second TTL,
bounded by share expiry. Snapshots filter immediately. Physical cleanup runs every
15 seconds while the service runs. Pins default to 86400 seconds. No location history
is exposed. Retry fingerprints and stopped share metadata currently have no pruning job.

This local increment lacks production authentication, scoped admin credentials,
Valkey, live socket delivery, outbox dispatch and proactive membership events.
Access is checked on requests. A removal and rejoin between checks can go undetected.
Do not use real locations. Production endpoints remain disabled.
