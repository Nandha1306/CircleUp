# CU-058 Events

Use Node 24, pnpm and Docker Desktop from the repository root. Run
`pnpm install --frozen-lockfile` then `pnpm local:up`. Wait for LOCAL_APP_READY.
The launcher creates circleup_events, applies migrations once and serves Events
on private mTLS port 8110. Use the member proxy at http://127.0.0.1:5173 for
API calls. It sends /v1 to APISIX on 18444. /docs serves development Swagger.
Run `pnpm local:down` when done. Avoid running another local stack on these ports.

## Personal check in Postman and Swagger

1. In a private, unsynced Postman workspace set base to http://127.0.0.1:5173/v1.
   Send POST {{base}}/auth/otp/request with X-CircleUp-Client set to mobile,
   Content-Type application/json and body `{"email":"pavi.demo@example.test"}`.
2. Read the local code at http://localhost:5175. POST {{base}}/auth/otp/verify
   with the same headers and `{"email":"pavi.demo@example.test","code":"<local code>"}`.
   Use the returned accessToken as a temporary Bearer token. Never save or share it.
3. GET {{base}}/groups with Bearer authorization. Copy the id of CircleUp demo.
   Open http://127.0.0.1:5173/docs, click Authorize and enter only the accessToken.
   Choose Try it out. Use the copied groupId for each operation.
4. POST /groups/{groupId}/events with a fresh UUID in Idempotency-Key and this JSON.

```json
{"title":"Picnic","startsAt":"2027-01-16T12:00:00+05:30","timeZone":"Asia/Kolkata","place":"Park","reminderMinutes":[15]}
```

5. Expect 201 and 06:30 UTC. Repeat with the same key for the same id.
   Changing title with that key gives 409. Use a new key to create a second event.
6. GET /groups/{groupId}/events with limit 1 and no cursor. Paste nextCursor into
   cursor to fetch the next page. GET /groups/{groupId}/events/{eventId} with
   the first id. PUT that path plus /rsvp with `{"choice":"yes"}`, then
   `{"choice":"maybe"}`. Expect 200 each time and one changed answer.
   Log out in Swagger and retry GET for 401. Close private sessions afterward.

## Automated verification

With the launcher stopped, run in PowerShell from the root.

```powershell
$env:CU058_ACCEPTANCE='1'
$env:NODE_ENV='test'
pnpm local:up
Remove-Item Env:CU058_ACCEPTANCE, Env:NODE_ENV
```

The test provisions synthetic accounts and a separate group, checks the probes,
Swagger and real gateway, removes a test member and shuts down the launcher.
Use a disposable PostgreSQL database with schema creation rights for the focused
suite. Set EVENTS_TEST_URL privately and EVENTS_DB_TEST to 1, then run
`pnpm exec vitest run services/events/src/repository.test.ts` and `pnpm check`.
Each run creates and removes only a random test schema.

## Standalone service

Apply migrations/001_events.sql once to an empty Events database before launch.
Supply EVENTS_DATABASE_URL, MEMBER_JWT_PUBLIC_KEY_FILE, MEMBER_JWT_ISSUER,
MEMBER_JWT_AUDIENCE, MEMBER_JWT_KEY_ID, MEMBER_IDENTITY_TARGET and
MEMBER_IDENTITY_TLS_DIR. Configure EVENTS_GROUPS_GRPC_ADDRESS and
EVENTS_GROUPS_CA_FILE, EVENTS_GROUPS_CERT_FILE, EVENTS_GROUPS_KEY_FILE for
the Groups client. Mount server ca.pem, cert.pem and key.pem under /run/tls.
Run `node --import tsx services/events/src/server.ts` from the root.
The gateway compose file covers transport. Use local:up for provisioned peers
and real login. A 503 warrants checking migration state and private RPC health.
See the [learning guide](../../learning/events/README.md).
