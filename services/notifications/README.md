# CircleUp Notifications Service

## Overview

The Notifications Service is responsible for managing user
notifications, notification preferences, notification devices
and delivery receipts. External delivery is pending.

The current implementation provides PostgreSQL persistence,
notification retrieval, cursor-based pagination, input validation
and database-aware readiness.

## Technology Stack

| Technology | Purpose |
| --- | --- |
| Node.js 24 | Backend runtime |
| TypeScript | Type-safe application development |
| Fastify | HTTP API framework |
| pnpm 10.28.2 | Package management |
| PostgreSQL 17 | Database |
| pg | PostgreSQL client |
| Docker | Containerisation |
| Vitest | Automated testing |
| esbuild | Application bundling |

## Service Configuration

- Workspace: @circleup/notifications
- Port: 8107
- Database: circleup_notifications
- Local protocol: HTTP
- Production transport: HTTPS with mutual TLS

## Project Structure

```text
services/notifications/
├── migrations/
│   ├── 001_notification_foundation.sql
│   ├── 002_delivery.sql
│   ├── 003_announcements.sql
│   ├── 004_announcement_quarantine.sql
│   └── 005_arrival_event_id.sql
├── src/
│   ├── repositories/
│   │   ├── notification.repository.ts
│   │   └── writes.ts
│   ├── arrival.ts
│   ├── db.ts
│   ├── routes.ts
│   ├── swagger.ts
│   ├── writes.ts
│   └── server.ts
├── Dockerfile
├── package.json
└── README.md

tests/
├── notifications.test.ts
├── notification-delivery.test.ts
└── acceptance/swagger.mjs
```

## Important Files

| File | Responsibility |
| --- | --- |
| server.ts | Starts the service and registers database readiness |
| routes.ts | HTTP routes, validation and error handling |
| db.ts | PostgreSQL connection pool and readiness |
| notification.repository.ts | SQL queries, user filtering and pagination |
| 001_notification_foundation.sql | Database tables and indexes |
| 005_arrival_event_id.sql | Per-recipient idempotency key for arrival inbox rows |
| notifications.test.ts | Automated route and readiness tests |
| Dockerfile | Builds and packages the service |

## Database Design

The Notifications Service owns four PostgreSQL tables. Migration 002 prepares the delivery table for the separate worker increment.

| Table | Purpose |
| --- | --- |
| notifications | Stores user notifications |
| notification_preferences | Stores notification preferences |
| notification_devices | Stores registered devices |
| notification_delivery | Deduplicates references and tracks retries and suppression |

The notification index supports efficient retrieval using
user ID, creation timestamp and notification ID.

Parameterized SQL queries are used to prevent direct
interpolation of user-controlled values into SQL statements.

## Location arrival handoff boundary

The `src/arrival.ts` helper pages active, policy-eligible members through
Groups `ListEligibleGroupMembers`, excludes the arriving member, checks current eligibility
immediately before inbox insertion, honors muted-group preferences and deduplicates by
`(event_id,user_id)`. It writes inbox rows only; push and email are not used.

`src/arrival-consumer.ts` reads `location.events` with its own consumer group. Before each insert,
`src/arrival-checks.ts` asks Location (is the share still on?), Groups (still a member?) and
Identity (account active?). The local app runs it. Elsewhere, start `pnpm notifications:arrivals`
with `DATABASE_URL`, `EVENTS_VALKEY_URL`, `NOTIFICATIONS_GROUPS_TARGET`, `NOTIFICATIONS_LOCATION_TARGET`,
`MEMBER_IDENTITY_TARGET` and `NOTIFICATIONS_GROUPS_TLS_DIR`. That deployment has not been verified.

## Architecture and Request Flow

```text
Client
  |
  v
Fastify HTTP Route
  |
  v
User Identification and Input Validation
  |
  v
Notification Repository
  |
  v
PostgreSQL Connection Pool
  |
  v
PostgreSQL Database
  |
  v
JSON Response
```

The repository layer separates database operations from
HTTP routing. This improves maintainability and allows
HTTP behavior to be tested independently of PostgreSQL.

## API Endpoints

| Method | Endpoint | Status |
| --- | --- | --- |
| GET | /v1/notifications | Implemented locally |
| PUT | /v1/notifications/{notificationId}/read | Local development |
| PUT | /v1/notifications/devices/{deviceId} | Local development |
| GET | /v1/notifications/preferences | Implemented |
| PUT | /v1/notifications/preferences | Local development |
| GET | /healthz | Implemented |
| GET | /readyz | Implemented |

## Notification settings

GET /v1/notifications/preferences returns the signed-in member's own email,
push and muted-circle choices, in the shape that PUT accepts, with
Cache-Control: no-store. A member without a saved row gets email off, push on
and nothing muted, because the senders apply those values. PUT replaces the
whole row, so clients must load the current choices before saving. See the
[settings lesson](../../learning/notifications/11-settings.md).

## Notification Retrieval

GET /v1/notifications retrieves notifications belonging
to the development test user.

Supported query parameters:

- limit: Defaults to 25. Accepts values from 1 to 100.
- cursor: Encoded pagination cursor from a previous response.

Example:

```text
GET /v1/notifications?limit=2
```

Example response:

```json
{
  "items": [
    {
      "id": "a0941bcd-2bca-44c1-a251-85fd8f37b633",
      "kind": "invite.created",
      "title": "You have been invited to a group",
      "createdAt": "2026-12-17T15:25:20.966503Z",
      "read": false
    }
  ]
}
```

When additional records exist, the response includes
a nextCursor value.

Pagination uses both creation timestamp and notification ID
to maintain deterministic ordering when multiple notifications
have identical timestamps.

## Error Handling

| Status | Meaning |
| --- | --- |
| 200 | Successful retrieval |
| 400 | Invalid limit or cursor |
| 401 | Authentication required |
| 404 | Unknown route |
| 503 | Database or service temporarily unavailable |

Internal database error details are not exposed to clients.

## Health and Readiness

### Health

GET /healthz checks whether the HTTP application is running.

Example:

```json
{
  "service": "notifications",
  "status": "ok"
}
```

### Readiness

GET /readyz resolves columns in all four tables with LIMIT 0. A missing delivery table returns 503. This does not check the mail provider or Valkey.

A successful schema probe returns HTTP 200.

```json
{
  "service": "notifications",
  "status": "ready"
}
```

When the database check fails, it returns HTTP 503:

```json
{
  "service": "notifications",
  "status": "not_ready"
}
```

The application remains healthy during temporary database
failures while reporting that it is not ready to serve
database-dependent requests.

## Local Development Setup

### Prerequisites

- Node.js 24
- pnpm 10.28.2
- Docker Desktop
- PowerShell

Verify the installed versions:

```powershell
node -v
pnpm -v
docker --version
```

Install project dependencies from the repository root:

```powershell
pnpm install --frozen-lockfile
```

## PostgreSQL Setup

For a new local database, configure a development password:

```powershell
$env:NOTIFICATIONS_DB_PASSWORD = Read-Host "Choose a local database password"
```

Create the PostgreSQL container:

```powershell
docker run -d `
  --name circleup-notifications-db `
  -e POSTGRES_USER=notifications_user `
  -e "POSTGRES_PASSWORD=$env:NOTIFICATIONS_DB_PASSWORD" `
  -e POSTGRES_DB=circleup_notifications `
  -p 127.0.0.1:5433:5432 `
  -v circleup-notifications-data:/var/lib/postgresql/data `
  postgres:17-alpine
```

The named Docker volume preserves database records when
the container is stopped or restarted.

For an existing database container, use:

```powershell
docker start circleup-notifications-db
```

Verify database readiness:

```powershell
docker exec circleup-notifications-db pg_isready -U notifications_user -d circleup_notifications
```

## Database Migration

Copy the migration into the database container:

```powershell
docker cp services/notifications/migrations/001_notification_foundation.sql circleup-notifications-db:/tmp/001_notification_foundation.sql
```

Execute the migration:

```powershell
docker exec circleup-notifications-db psql -U notifications_user -d circleup_notifications -v ON_ERROR_STOP=1 -f /tmp/001_notification_foundation.sql
```

Apply migration 002 after 001. It creates the delivery table and due index.
An older experimental 002 table may need a separate upgrade. Check for
member_id, group_id and the suppressed state before using an older database.

```powershell
Get-Content -Raw services/notifications/migrations/002_delivery.sql | docker exec -i circleup-notifications-db psql -X -U notifications_user -d circleup_notifications -v ON_ERROR_STOP=1 --single-transaction -f -
```

For a fresh database, apply migrations 003, 004 and 005 in numeric order as well.
Migration 005 adds the arrival-event deduplication key required by readiness:

```powershell
Get-Content -Raw services/notifications/migrations/003_announcements.sql | docker exec -i circleup-notifications-db psql -X -U notifications_user -d circleup_notifications -v ON_ERROR_STOP=1 --single-transaction -f -
Get-Content -Raw services/notifications/migrations/004_announcement_quarantine.sql | docker exec -i circleup-notifications-db psql -X -U notifications_user -d circleup_notifications -v ON_ERROR_STOP=1 --single-transaction -f -
Get-Content -Raw services/notifications/migrations/005_arrival_event_id.sql | docker exec -i circleup-notifications-db psql -X -U notifications_user -d circleup_notifications -v ON_ERROR_STOP=1 --single-transaction -f -
```

Verify the database tables.

```powershell
docker exec circleup-notifications-db psql -U notifications_user -d circleup_notifications -c "\dt"
```

## Start the Notifications Service

Configure the local environment variables using the password
configured when creating the database container.

```powershell
$env:NOTIFICATIONS_DB_PASSWORD = Read-Host "Local database password"

$encodedPassword = [uri]::EscapeDataString($env:NOTIFICATIONS_DB_PASSWORD)

$env:CIRCLEUP_LOCAL = "1"

$env:DATABASE_URL = "postgresql://notifications_user:${encodedPassword}@127.0.0.1:5433/circleup_notifications"
```

Start the backend:

```powershell
pnpm --filter @circleup/notifications dev
```

The service listens on:

```text
http://127.0.0.1:8107
```

Environment variables apply to the current terminal session.
Never commit actual database credentials to Git.

## Verify the API

Open a separate PowerShell terminal.

Check application health:

```powershell
curl.exe -i http://127.0.0.1:8107/healthz
```

Check database readiness:

```powershell
curl.exe -i http://127.0.0.1:8107/readyz
```

Retrieve notifications:

```powershell
curl.exe -i http://127.0.0.1:8107/v1/notifications
```

Test pagination:

```powershell
curl.exe -i "http://127.0.0.1:8107/v1/notifications?limit=2"
```

Test invalid input:

```powershell
curl.exe -i "http://127.0.0.1:8107/v1/notifications?limit=0"
```

An empty items array is expected when no notifications
exist for the development user.

## Automated Testing

The service uses Vitest and Fastify injection to verify
HTTP behavior without starting a separate HTTP server.

Run Notifications-specific tests:

```powershell
pnpm exec vitest run tests/notifications.test.ts tests/notification-delivery.test.ts
```

Run the complete project test suite:

```powershell
pnpm test
```

Run all project validation stages:

```powershell
pnpm check
```

The Notifications-specific tests cover:

- Successful notification retrieval.
- Valid and invalid limits.
- Invalid cursor rejection.
- Valid cursor forwarding.
- Database failure handling.
- Database readiness.
- Application health during database failure.
- Development authentication restrictions.
- Versioned API route verification.

Database dependencies are mocked in these automated tests.
Real database connectivity, pagination and user filtering
have also been verified manually.

## Docker Build

Build the Notifications image from the repository root:

```powershell
docker build -f services/notifications/Dockerfile -t circleup-notifications .
```

The Dockerfile uses a multi-stage build.

The build stage installs root tooling and Notifications
workspace dependencies, including the PostgreSQL client.

The runtime stage contains the bundled application and
executes it using a non-root user.

## Docker Development Smoke Test

Configure the database connection URL for Docker Desktop:

```powershell
$env:NOTIFICATIONS_DB_PASSWORD = Read-Host "Local database password"

$encodedPassword = [uri]::EscapeDataString($env:NOTIFICATIONS_DB_PASSWORD)

$dockerDatabaseUrl = "postgresql://notifications_user:${encodedPassword}@host.docker.internal:5433/circleup_notifications"
```

Start a temporary development container:

```powershell
docker run -d --rm `
  --name circleup-notifications-test `
  -e NODE_ENV=development `
  -e CIRCLEUP_LOCAL=1 `
  -e "DATABASE_URL=$dockerDatabaseUrl" `
  circleup-notifications
```

Inspect the application logs:

```powershell
docker logs circleup-notifications-test
```

Verify readiness:

```powershell
docker exec circleup-notifications-test node -e "fetch('http://127.0.0.1:8107/readyz').then(async r => console.log(r.status, await r.text()))"
```

Verify notification retrieval:

```powershell
docker exec circleup-notifications-test node -e "fetch('http://127.0.0.1:8107/v1/notifications').then(async r => console.log(r.status, await r.text()))"
```

Stop the temporary container:

```powershell
docker stop circleup-notifications-test
```

This development smoke test does not verify production
mutual TLS or JWT authentication.

## Security

Without verification settings or an Authorization header, the local demo uses a fixed user.

The development identity is available only when:

- CIRCLEUP_LOCAL is set to 1.
- NODE_ENV is development, test or unset by the local launcher.

For Identity tokens configure all four settings before starting the server.
NOTIFICATIONS_PUBLIC_KEY_FILE points to the Identity ES256 public SPKI PEM file.
NOTIFICATIONS_TOKEN_ISSUER, NOTIFICATIONS_TOKEN_AUDIENCE and NOTIFICATIONS_TOKEN_KEY_ID
must match Identity. Never mount a signing key. Send Authorization Bearer with
the access token on all four routes. Cookie-only requests cannot select an account.
Configured verification disables the local fallback and Swagger. Unconfigured
production requests receive 401. This validates signed claims until expiry.
Immediate session revocation still needs an agreed resource-server policy.

Production transport requires mutual TLS certificates:

```text
/run/tls/key.pem
/run/tls/cert.pem
/run/tls/ca.pem
```

Refer to the [gateway documentation](../../gateway/README.md)
for gateway and certificate configuration.

Additional security measures include:

- Parameterized SQL queries.
- User-specific notification filtering.
- Input validation.
- Authentication header redaction.
- Non-root Docker runtime.
- Controlled error responses.
- Database connection and query timeouts.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| EADDRINUSE | Check whether port 8107 is already occupied |
| DATABASE_URL is not configured | Set the database connection environment variable |
| HTTP 503 | Verify database availability and connection configuration |
| HTTP 401 | Check development mode configuration |
| HTTP 404 on /notifications | Use /v1/notifications |
| pnpm not recognised | Install pnpm for the active Node.js version |
| Cannot resolve pg | Check Notifications workspace dependency installation |
| No test files found | Place test files under the root tests directory |
| Database connection refused | Check Docker and PostgreSQL container status |

## Verification Status

Historical checks reported for the inbox foundation before the write and delivery changes

- PostgreSQL database migration.
- Database table verification.
- PostgreSQL connection pool.
- Notification retrieval.
- Cursor-based pagination.
- User filtering with sample database records.
- Database readiness failure handling.
- 15 Notifications-specific automated tests.
- Complete project test suite: 21 tests passed.
- ESLint validation.
- TypeScript validation.
- API and event contract validation.
- Production build under Node.js 24.
- Docker image build.
- Docker development-mode application startup.
- Docker-to-PostgreSQL connectivity.
- Notification retrieval from inside Docker.

GitHub CI and independent PR approval are required
before merging.

## Current Limitations

- Deployment needs trusted Identity verification settings.
- Local development uses a fixed test identity.
- Production mutual TLS runtime integration remains unverified.
- Readiness resolves required tables and selected columns. It does not validate every constraint.
- Automated route tests mock database operations.
- Cursor validation does not exhaustively validate every
  possible malformed calendar date or encoding.
- Production publishers, recipient lookup and provider delivery remain pending.

## Local writes and Swagger

From the repository root run pnpm dev notifications with DATABASE_URL set
and migrations 001 and 002 applied. Open http://127.0.0.1:8107/docs for Swagger UI
or /docs/openapi.json for the filtered specification. The Docker image
omits the docs. Local writes affect the fixed development user.
Use a disposable account and fixture credentials. A missing or foreign
record returns 404. Database failures return 503. See src/writes.ts
for request checks and src/repositories/writes.ts for ownership predicates.

### Reproduce the Swagger checks

Use the repository root, Chrome and PostgreSQL 17 on loopback port 5433
with both migrations applied. Install the optional browser driver separately
from workspace dependencies. The test starts its own loopback server.
Supply the local notifications_user password only for this process.

~~~powershell
npm install --prefix .tmp/ni-acceptance --ignore-scripts --no-audit --no-fund playwright-core@1
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Local database password')).Password
try { node --import tsx tests/acceptance/swagger.mjs } finally { Remove-Item Env:PGPASSWORD }
~~~

The script submits real requests through Chrome and rolls back the test
transaction. Expected responses are 200 for listing, 204 for marking read,
204 for registering a device and 200 for preferences. For a readiness
failure, check the database URL and both migrations before retrying.

### Manual verification reported by Niviya on 20 December 2026

Niviya manually exercised all four Swagger endpoints, verified PostgreSQL
persistence, built and ran the Docker image, and cleaned up temporary test
data. She also tested the web and admin clients with fixtures in the combined
workspace. Its final pnpm check passed at 14:17 IST with 45 of 45 tests,
60 API paths, 22 event examples and successful builds. These counts refer
to the combined workspace. Frontend and worker changes are separate.

Run the isolated demonstration from the project root after installing the
optional database driver with npm install --prefix .tmp/ni-acceptance --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.3. Use
`pnpm --filter @circleup/notifications worker:fixture`. It builds a private
PGlite database, validates shared event examples and replays each twice.
Two mailbox entries and four acknowledgements are expected. The example
sends no external email and cannot consume the local PostgreSQL queue.

### Delivery runtime and integration decisions

In src/consumer.ts, runDeliveryRuntime starts the decoded stream reader
and the PostgreSQL retry loop together. Provide an abort-aware entries
iterator, schema validator, trusted recipient lookup, private content
resolver and idempotent mail adapter. A failed receipt stays unacknowledged.
The HTTP server does not start the worker. The stream adapter in src/stream.ts
exports entries(url, name, signal) and validate for runDeliveryRuntime.
Start in the repository root with a unique consumer name. Use rediss and set
EVENTS_CA_FILE for a private CA. The notifications-delivery-v1 group reads
the event field on identity.events and groups.events and reclaims after 60 seconds.
Malformed entries remain pending for an operator. Monitor XPENDING and investigate
upstream without logging the payload. Only the test harness uses plaintext loopback.

- Nandha owns Identity and stream conventions. Confirm the Valkey field
  encoding, consumer group, pending reclaim, invalid event handling and
  private deliveryId lookup. Never put OTP content into the stream or logs.
- Pavi owns Groups. Confirm private inviteId resolution, membership,
  invitation expiry and cancellation. Return undefined only for a verified
  external invite. A lookup failure must throw. Never trust event.subject
  as a recipient.
- Identity sends OTPs directly through its own OtpDelivery adapter.
  The Notifications identityEmail helper remains test-only. No second stream
  send or OTP RPC is needed. The custom delivery key provides correlation
  only. Groups invitation content still needs a separate approved contract.
  See [the Brevo guide](../../learning/notifications/08-brevo-email.md).
- Current local policy for Nandha and Pavi to confirm uses the database
  default of email off for members. An unmuted invite creates an inbox item
  even with email disabled. A muted group suppresses both. Optional member
  email is checked at receipt and before send. External invites use the
  explicit email channel. Required authentication email bypasses preferences.
  Browser push is sent by src/browser-push-worker.ts and respects the push
  preference. Phone push has no sender yet. See
  [the browser push guide](../../learning/notifications/09-browser-push.md).

src/delivery.ts claims due work with a 60-second lease. Use shorter provider
deadlines. Transient errors back off for 5 then 10 seconds. Inspect failed
jobs after three attempts. A successful send followed by a lost database
update can replay with the same provider key. Validate provider deduplication
and retention before deployment.

### Review verification

The local PostgreSQL 17 migration preserved four existing inbox rows.
Chrome exercised all four Swagger operations with rollback-only records.
The Docker development probe returned 200 for health, readiness and listing.
See the [worker lesson](../../learning/notifications/02-delivery.md).

## Maintenance and Extension

When implementing additional endpoints:

1. Review the existing OpenAPI contract.
2. Add database operations to the repository layer.
3. Register HTTP handlers in routes.ts.
4. Validate all incoming request parameters.
5. Enforce user ownership using verified identity.
6. Add automated tests under the root tests directory.
7. Update this README.
8. Run pnpm check before submitting a pull request.

Coordinate authentication and event delivery contracts
with the responsible service owners before integration.



## Integration verification

PR #3 landed in release 3b796ca. Run these commands from the repository root
in separate PowerShell processes so test environment variables remain isolated.
Docker Desktop must use Linux containers.

~~~powershell
pnpm.cmd install --frozen-lockfile
powershell.exe -NoProfile -File tests/acceptance/notifications-live.ps1
docker build -f services/notifications/Dockerfile -t circleup-notifications:ni-a02-verified .
node --import tsx tests/acceptance/notifications-mtls.mjs
~~~

The first test starts disposable PostgreSQL 17 and Valkey 8 containers.
It exercises signed Identity tokens with temporary keys, four routes, replay,
preferences, device isolation and retries. Test publishers, recipient lookup
and mailbox remain synthetic. The second test uses a disposable CA, requires
a client certificate and checks unauthorized and unready responses.
No deployed gateway or external provider is involved.

## Connected member sessions

With MEMBER_JWT_PUBLIC_KEY_FILE configured, Notifications uses the shared member verifier and live Identity session-status RPC before resolving the current user. Configure the same public JWT labels and authorized private status peer as Groups. Legacy standalone/local configuration remains separate. The integrated gateway/browser tests verify inbox access and denial after logout; they do not prove external email delivery. See the [integration lesson](../../learning/tasks/05-integration.md).

The mailbox requires explicit NODE_ENV=test or both NODE_ENV=development and CIRCLEUP_LOCAL=1. An unset mode is denied. Browser registrations require absolute HTTPS endpoints without embedded credentials and nonblank subscription keys. Delivery stays disconnected pending provider approval.

## CU-076 personal acceptance

1. Use Node 24, Docker Desktop and `pnpm install --frozen-lockfile`. Start
   `pnpm local:up` and wait for LOCAL_APP_READY. Open http://localhost:5173.
   Use a demo email and its local mailbox at http://localhost:5175.
2. Choose Notifications, then Load inbox. Compare All, Unread only and
   Read only. Mark one unread item read. Expect the unread count to fall by
   one. If the welcome row is already read, use the automated test below.
3. Choose More when available. Counts and filters cover the loaded pages.
   Refresh begins again on page one. Open my circles should reach the member
   workspace for a group-linked item. Verify the read row after reloading and
   signing back in. Use another browser profile with another demo account.
   Identical welcome titles can refer to separate records.
4. For the automated Chrome check keep the launcher running. In a separate
   PowerShell session set NODE_ENV to test and CU076_TEST_URL privately to the
   launcher's local Notifications database on 127.0.0.1 port 35434. Run
   `node --import tsx tests/acceptance/inbox-browser.mjs`. It adds 26 rows
   for a demo account, removes those rows on exit and may wait for OTP
   cooldown. Do not run concurrent sign-ins for those accounts.
5. For native acceptance use a compatible Expo SDK 58 client or development
   build, EXPO_PUBLIC_API_MODE=gateway and EXPO_PUBLIC_API_BASE_URL pointing
   to a trusted, device-reachable HTTPS gateway ending in /v1. Leave
   EXPO_PUBLIC_REALTIME_MEMBER and EXPO_PUBLIC_GROUPS_DEMO off. Run
   `pnpm mobile`, sign in, open Notifications from My circles, load and
   filter the list, mark read, then return and reopen. Check TalkBack or
   VoiceOver and larger text. The HTTP browser proxy is for local tests.

See [the walkthrough](../../learning/notifications/03-inbox-clients.md).
No provider subscription or outgoing message is needed for inbox checks.

## Standalone poll inbox worker

The HTTP server (`server.mjs`) does not start the poll closure consumer. Run
`services/notifications/src/poll-inbox-worker.ts` as its own process:

- Local: `pnpm notifications:polls`
- Docker: `node poll-inbox-worker.mjs`

Required environment variables:

- `DATABASE_URL` — Notifications PostgreSQL connection string (with migration `005_poll_inbox.sql` applied)
- `EVENTS_VALKEY_URL` — Valkey stream URL (`rediss://` in production)
- `GROUPS_MEMBERSHIP_ADDRESS` — Groups gRPC `host:port`
- `GROUPS_MEMBERSHIP_TLS_DIR` — directory containing `ca.pem`, `cert.pem`, and `key.pem`

Members who muted the circle in `notification_preferences.muted_group_ids` get no
closed-poll row. The closure receipt is still saved, so unmuting later does not
produce a late notice.

The worker uses mutual TLS to call `MembershipService.ListEligibleGroupMembers`
with `include_forming: true`, so the Notifications client certificate SHA-256
fingerprint must be allowlisted in Groups via
`GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS`. See
[lesson 05](../../learning/notifications/05-poll-inbox.md).

## Invitation email worker

The existing `pnpm notifications:invites` command loads `.env.notifications.local`
and `.env.events.local`. It starts delivery; it is **not** a configuration check.
Do not run it merely to validate credentials.

For credential preparation without changing any running environment, use
`D:\cu-invites\.env.invitation-email.local` in the invitation worktree. This file is
Git-ignored and is not loaded automatically by the demo or existing worker.
Keep it restricted to the operator and SYSTEM, outside synced folders. Do not
put invitation credentials in `.env.demo.local`: the local launcher also uses
that file to enable Identity OTP delivery to real addresses.

Enter these values locally in an editor, never in chat or a terminal command:

| Variable | Purpose |
|---|---|
| `BREVO_API_KEY` | Brevo API key with transactional email send permission; not an SMTP key |
| `BREVO_SENDER_EMAIL` | Existing sender verified in that Brevo account |
| `BREVO_SENDER_NAME` | Optional display name, at most 100 characters, no control newlines |
| `MEMBER_WEB_ORIGIN` | Approved HTTPS member-app origin, without a private invitation token |

Run `pnpm notifications:invites:config` from this worktree after saving. It reads
only this dedicated file, validates with the actual adapter, prints no values,
and performs no HTTP, database, worker or send operation. An optional file path
may be supplied after the command. READY means syntax only: provider credentials,
sender verification, account credits and network permissions are not established
by an offline check. Do not share the file or screenshots containing its values.

The verified sender/account can be reused without changing Identity's process
configuration. Prefer a separate invitation API key so revocation does not affect
OTP. Separate keys do not isolate account quotas, limits, sender reputation or
provider outages. Brevo documents [verified senders](https://developers.brevo.com/docs/getting-started-with-senders-and-domains)
and [provider limits](https://developers.brevo.com/docs/api-limits). Coordinate rollout capacity with Identity's owner; do not rotate
its key, modify its sender, or consume its pending jobs.

Before any authorized deployment, configure the worker's `DATABASE_URL`
(Notifications only), `EVENTS_VALKEY_URL`, `GROUPS_MEMBERSHIP_ADDRESS`,
`GROUPS_MEMBERSHIP_TLS_DIR` (`ca.pem`, `cert.pem`, `key.pem`) and
`MEMBER_WEB_ORIGIN`. Groups must enable `GROUPS_INVITE_EMAILS=1`, have its event
producer/outbox running, and allowlist the worker certificate with
`GROUPS_INVITE_EMAIL_CLIENT_FINGERPRINTS`. Apply existing service migrations in the
approved target environment and upgrade legacy unfiltered delivery consumers.
Do not migrate or restart the demo for this preparation.

If later authorized to start the standalone worker, inject the dedicated
invitation secret file **only into that worker**, alongside its Notifications
and event configuration. The stock `pnpm notifications:invites` command does not
load it. The equivalent Node launch can add `--env-file=.env.invitation-email.local`
after the other env-file options. Keep credentials in the deployment secret store
for hosting. No delivery activation or real email is authorized by saving a file.

The invitation consumer reads only `groups.events`, uses its own consumer group
and claims only invitation receipts. Identity's direct OTP sender is unchanged.
Recipient addresses are resolved just in time through the allowlisted Groups RPC;
expired/answered invitations and disabled circles are suppressed. Duplicate events
and logical invitation IDs share a database receipt. Provider receipt is not
exactly-once: `X-CircleUp-Delivery-Key` is a correlation header, and lost-response
Brevo deduplication remains unverified. See [lesson 11](../../learning/notifications/11-invitation-email-delivery.md)
for retry, binding and expiry details.
## Standalone "you are now 18" worker

`pnpm notifications:turning-18` (Docker: `node adult-notice-worker.mjs`) reads
`member.became_adult` from `identity.events` and adds one inbox row for the member.
It needs only `DATABASE_URL` and `EVENTS_VALKEY_URL`, and no new migration. See
[Identity lesson 19](../../learning/services/identity/19-turning-18.md).

## Staging event announcements

HTTP 202 means Events saved the request. Two long-running processes move it
from PostgreSQL through Valkey to eligible inboxes. Keep both HTTP deployments
and the existing poll publisher. No new schema, public port, email or push
provider is needed. Do not run these jobs alongside the local launcher.

| Role | Repository root with injected environment | Container command from /app | Required secrets and settings |
|---|---|---|---|
| Events publisher | `pnpm events:announcements` | `node announcement-publisher.mjs` | `EVENTS_DATABASE_URL` for Events and `EVENTS_VALKEY_URL` |
| Notifications consumer | `pnpm notifications:announcements` | `node announcement-worker.mjs` | `DATABASE_URL` for Notifications, `EVENTS_VALKEY_URL`, `GROUPS_MEMBERSHIP_ADDRESS` and `GROUPS_MEMBERSHIP_TLS_DIR` |

1. Build each image from the repository root using its service Dockerfile at
   the same approved revision. Create one replica per role using that service's
   image and override only the command. Keep the default server command for HTTP.
   Use the existing staging secret references and private network. Never share
   database accounts between services. Verify existing migrations, including
   Events 003_announce and 005_reminders and Notifications 001 through 004.
2. Use the same Valkey endpoint and database on both sides with `rediss://`.
   Mount `EVENTS_CA_FILE` for a private CA. If Valkey uses client authentication,
   set both `EVENTS_VALKEY_CERT_FILE` and `EVENTS_VALKEY_KEY_FILE`. Do not enable
   local fixtures. Permit XADD for Events and XGROUP CREATE, XAUTOCLAIM,
   XREADGROUP and XACK for Notifications on `events.events`. Allow connection
   health commands required by the existing Valkey client.
3. Set the Groups address to its private DNS name and port (host:port).
   Mount the Notifications client identity as ca.pem, cert.pem and key.pem
   under `GROUPS_MEMBERSHIP_TLS_DIR`, readable by the node user. Groups must
   trust that certificate and include its fingerprint in
   `GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` for ListEligibleGroupMembers.
4. Review retained stream history and pending outbox counts before rollout.
   A new consumer group starts at retained history, so old requests can deliver.
   Start Notifications first, verify healthy logs, then start Events. Use a
   process restart policy, SIGTERM and time for the current bounded batch to
   finish. The workers expose no HTTP endpoint. Alert on persistent
   EVENT_WORKER_UNAVAILABLE, growing lag, stale pending entries or a growing
   unpublished queue. Acknowledgement counts include ignored and duplicate
   stream entries. They are not inbox counts.
5. Send one authorized synthetic announcement in a test circle. Confirm the
   original outbox ID gets published_at, the same envelope_id appears once in
   announcement_receipts, and the eligible peer sees one Group event announcement.
   Check sender, muted and blocked exclusions. Use XINFO GROUPS events.events
   and XPENDING events.events notifications-announcements-v1 on the trusted
   console. Look for settled lag and no stuck work. Never paste credentials,
   payloads or membership lists into logs.

The generic `node producer-worker.mjs events` reads event_event_outbox for polls.
The dedicated publisher claims only event.announce_requested from
event_announce_outbox. Edits, cancellations and scheduled reminders are outside
this publisher's scope. The shared consumer can handle published edits and
cancellations. Never attach this deployment to an active reminder publisher
without an Events-owned schedule validation path. Unexpected unprocessed
reminders remain pending, protecting against stale delivery. The local launcher
retains its scheduler and full validation.

If delivery stalls, check the Events lease and next_attempt_at first, then TLS,
Groups authorization, pending age and announcement_sender_quarantine. Failed
publishes retry after five seconds. Abandoned claims and stream entries are
recoverable after 60 seconds. Stop the publisher first for rollback, then the
consumer. Preserve outbox rows, stream group, receipts and volumes. Never reset
the cursor or manually acknowledge failed work.
