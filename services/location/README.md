# Location service (PA-A05 and A05 integration)

Use synthetic data only. Run from the repository root with the release Node and pnpm versions.
The local server listens on 127.0.0.1:8105. It reads the OpenAPI request schemas
and calls Groups CheckMembership on loopback port 9102 (override with LOCATION_GROUPS_PORT).
Keep pnpm dev groups running with its own database. Use a separate database for Location.

For verified member mode and live delivery, use the A05 section below. The following
older setup is the explicitly separate local identity fixture.

## Legacy fixture setup in PowerShell

For a fresh local database on the existing development Postgres container, run once.
Skip createdb if the database exists. Apply migrations 001 through 005 in order.
For an existing database, stop Location and apply only migrations not already installed;
resolve any organization-policy conflicts before applying 002. See the [organization
policy guide](../../learning/PA-A05-location-policy.md) for conflict handling.

```powershell
docker start circleup-groups-db
docker exec circleup-groups-db createdb -U groups_user circleup_location
Get-Content -Raw services/location/migrations/001_location.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
Get-Content -Raw services/location/migrations/002_organization_scope.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
Get-Content -Raw services/location/migrations/003_event_outbox.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
Get-Content -Raw services/location/migrations/004_policy_history.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
Get-Content -Raw services/location/migrations/005_arrival_alerts.sql | docker exec -i circleup-groups-db psql -v ON_ERROR_STOP=1 -U groups_user -d circleup_location
```

In a new terminal run the service. This example reuses the local development role.
Use separate least-privilege roles before deployment.

```powershell
$env:PGPASSWORD = docker exec circleup-groups-db printenv POSTGRES_PASSWORD
$env:LOCATION_DATABASE_URL = 'postgresql://groups_user@127.0.0.1:5432/circleup_location'
pnpm dev location
```

Check /readyz with curl.exe on port 8105. A 503 can indicate missing tables or a missing URL.
Readiness requires the share, pin, event-outbox and arrival-alert tables.
Requests also require a working membership RPC.
Use Bearer local-1 through local-4 as in Groups. An active group must meet its minimum size.
POST /v1/groups/{groupId}/location/shares with durationSeconds 60 to 900 by default.
Optionally include `arrivalAlert: { pinId, consent: true }` to bind an alert to a current
pin in the same group. Location snapshots the destination; later pin edits do not move it.
DELETE /shares/{shareId}/arrival-alert revokes the alert while leaving the timed share active.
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

Arrival-alert evaluation is also in the point transaction. A qualifying point is no more
than 60 seconds old, not future-dated, has GPS accuracy at most 50m, and has haversine
distance plus accuracy at most 100m. A share/destination can claim one event despite
concurrent point updates. Event envelopes contain group/share/user identifiers only;
coordinates remain in the protected Location database and the owner's authenticated export.

Real member mode is selected by MEMBER_JWT_PUBLIC_KEY_FILE and verifies Identity access tokens.
The local identity fixture is rejected in that mode; deployed APIs require real verification.
Scoped admin credentials and proactive cross-service revocation remain A06 work.
The web screen reads browser GPS only after explicit location-sharing consent and stops
collection when the screen is hidden or the timed share ends. Arrival-alert consent is
currently exposed on web only; mobile consent and native-device acceptance remain pending.

## A05 actual event delivery

Copy config.example.env into ignored .env.location.local and configure your own database role.
Run pnpm location:migrate once before starting pnpm location:serve. The migration runner
checks database ownership, records versions and adopts existing baseline tables only after probes.
Location migration 002 normalizes policy scope casing; stop Location and resolve any reported
duplicate organization policies before running it. Migrations never run automatically on API startup.

Run pnpm location:publish in a separate terminal with .env.events.local configured.
The new location_event_outbox is distinct from the existing policy/audit outbox. Pin, share,
point, stop, policy and cleanup changes append location.changed on their business transaction.
Only group/share/user IDs and envelope metadata enter `location.arrival`; coordinates never
enter events or service logs.
The publisher retries stable IDs until stream publication is confirmed. Realtime's separate
realtime:groups worker translates these events into snapshot invalidations.
Notifications has a local/testable fanout and inbox insert helper, but no production stream
consumer is registered. Production delivery remains disabled until its certificate allowlist,
current-eligibility adapter and account-suspension check are provisioned and reviewed.

Local membership RPC defaults to loopback:9102. Deployment uses LOCATION_GROUPS_TARGET
and client ca.pem/key.pem/cert.pem in LOCATION_GROUPS_TLS_DIR (default /run/tls), with mutual TLS.
The private arrival-validity RPC listens on 9105 and requires mutual TLS.
`LOCATION_ARRIVAL_TLS_DIR` contains its server key, certificate and trusted CA;
`LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS` is the explicit
comma-separated SHA-256 fingerprint allowlist for `CheckArrivalEventCurrent`.
An empty allowlist denies every caller; malformed entries prevent startup.
Configure separate service certificates and rotate by temporarily allowing both
old and replacement fingerprints before removing the retired fingerprint.
Direct local browser calls can use CIRCLEUP_LOCAL_TLS_DIR and MEMBER_WEB_ORIGIN matching
the HTTPS member UI. See the [integration learning guide](../../learning/services/realtime/10-member-screens-and-verification.md).

## A06 authorization

Real member mode requires MFA-backed admin credentials for policy endpoints and checks domain/scope grants before access. Groups/Location member and admin requests consult Identity's private mTLS session-status API; configure MEMBER_IDENTITY_TARGET and MEMBER_IDENTITY_TLS_DIR. Location audits the actual account UUID and emits invalidations only for matching policy scopes. Apply Identity migration 004 and provision the private admin-grants file before elevation. See the local learning/services/realtime/11-live-revocation-and-tls.md guide for setup, examples and limits.
