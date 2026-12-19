
# CircleUp Notifications Service

## Overview

The Notifications Service is responsible for managing user
notifications, notification preferences, notification devices
and future notification delivery.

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
│   └── 001_notification_foundation.sql
├── src/
│   ├── repositories/
│   │   └── notification.repository.ts
│   ├── db.ts
│   ├── routes.ts
│   └── server.ts
├── Dockerfile
├── package.json
└── README.md

tests/
└── notifications.test.ts
```

## Important Files

| File | Responsibility |
| --- | --- |
| server.ts | Starts the service and registers database readiness |
| routes.ts | HTTP routes, validation and error handling |
| db.ts | PostgreSQL connection pool and readiness |
| notification.repository.ts | SQL queries, user filtering and pagination |
| 001_notification_foundation.sql | Database tables and indexes |
| notifications.test.ts | Automated route and readiness tests |
| Dockerfile | Builds and packages the service |

## Database Design

The Notifications Service owns three PostgreSQL tables.

| Table | Purpose |
| --- | --- |
| notifications | Stores user notifications |
| notification_preferences | Stores notification preferences |
| notification_devices | Stores registered devices |

The notification index supports efficient retrieval using
user ID, creation timestamp and notification ID.

Parameterized SQL queries are used to prevent direct
interpolation of user-controlled values into SQL statements.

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
| PUT | /v1/notifications/{notificationId}/read | Planned |
| PUT | /v1/notifications/devices/{deviceId} | Planned |
| PUT | /v1/notifications/preferences | Planned |
| GET | /healthz | Implemented |
| GET | /readyz | Implemented |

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

GET /readyz executes a lightweight PostgreSQL SELECT 1 query.

When PostgreSQL is available, it returns HTTP 200:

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

Verify the database tables:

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
pnpm exec vitest run tests/notifications.test.ts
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

The service currently uses a fixed development test user.

The development identity is available only when:

- CIRCLEUP_LOCAL is set to 1.
- NODE_ENV is not production.

Requests outside development mode are rejected until
verified authentication is integrated.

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

The following checks have passed locally:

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

- Production JWT authentication is not integrated.
- Local development uses a fixed test identity.
- Production mutual TLS runtime integration remains unverified.
- Readiness checks database connectivity rather than the
  complete database schema.
- Automated route tests mock database operations.
- Cursor validation does not exhaustively validate every
  possible malformed calendar date or encoding.
- Notification delivery and event consumption are not
  implemented yet.

## Planned Features

- Mark notifications as read.
- Register and update notification devices.
- Update notification preferences.
- Swagger UI integration.
- SMS OTP delivery.
- Identity Service integration.
- Group invitation notifications.
- Valkey Streams event consumption.
- Duplicate event prevention.
- Push notification delivery.

Email delivery is not currently planned. The existing email
preference field is retained for contract compatibility.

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
