# Events: CU-058 and CU-059 calls and announcements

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

Apply migrations/001_events.sql, migrations/002_polls.sql, migrations/003_announce.sql,
migrations/003_poll_closing.sql, migrations/004_announcement_group_rate.sql,
migrations/005_reminders.sql, migrations/006_poll_event.sql,
migrations/007_policy_admin.sql, migrations/008_event_changes.sql and
migrations/009_event_update_notices.sql in order
once before launch. The two 003 files change separate tables.
Supply EVENTS_DATABASE_URL, MEMBER_JWT_PUBLIC_KEY_FILE, MEMBER_JWT_ISSUER,
MEMBER_JWT_AUDIENCE, MEMBER_JWT_KEY_ID, MEMBER_IDENTITY_TARGET and
MEMBER_IDENTITY_TLS_DIR. Configure EVENTS_GROUPS_GRPC_ADDRESS and
EVENTS_GROUPS_CA_FILE, EVENTS_GROUPS_CERT_FILE, EVENTS_GROUPS_KEY_FILE for
the Groups client. Mount server ca.pem, cert.pem and key.pem under /run/tls.
Run `node --import tsx services/events/src/server.ts` from the root.
The gateway compose file covers transport. Use local:up for provisioned peers
and real login. A 503 warrants checking migration state and private RPC health.
See the [learning guide](../../learning/events/README.md).

Admins read, change, list and restore the events switch at `/v1/admin/policies/events`,
`/history` and `/rollback`. A restore saves the old value as a new version. See
[lesson 09](../../learning/events/09-event-settings.md).

## CU-059 event calls

`POST /v1/groups/{groupId}/events/{eventId}/call` (`startEventCall`) accepts
`{"mode":"audio"}` or `{"mode":"video"}` and a 16–512 character
`Idempotency-Key`. It returns 201 with `callId` and ISO `expiresAt`. Retry the
same event, mode and key for the same result. A current member must have access
to both the circle and its event. The operation is also available in `/docs`.

Standalone Events optionally reads `EVENTS_CALLS_GRPC_ADDRESS` (for example
`calls:9109`), `EVENTS_CALLS_CA_FILE` (default `/run/tls/ca.pem`),
`EVENTS_CALLS_CERT_FILE` (default `/run/tls/cert.pem`) and `EVENTS_CALLS_KEY_FILE`
(default `/run/tls/key.pem`). Supply the dedicated Events client certificate.
Calls must set `CALLS_CONTROL_EVENTS_FINGERPRINT` to that certificate's exact
SHA-256 fingerprint. Keep this private gRPC port off the public gateway.
The local launcher supplies the address and generated Events certificate.

Without a usable Calls configuration, only this new route returns 503;
ordinary Events features and readiness remain available. An existing call
returns 409 `CALL_ALREADY_ACTIVE`; changed retry input returns 409
`IDEMPOTENCY_CONFLICT`. See [lesson 02](../../learning/events/02-event-calls.md)
for all replies, shutdown behavior and acceptance commands. Calls require no
additional migration. Announcements use the separate outbox described below.

## CU-059 personal check

1. In My circles open **CircleUp demo** and create or open an event.
   In a second browser profile sign in as another demo member and load the inbox.
2. Select **Notify everyone** and first try **Cancel notification**. No request
   should be sent. Repeat and select **Send notification** once. The client
   sends `{"action":"notify"}` to `POST /v1/groups/{groupId}/events/{eventId}/announce`.
   A 202 means Events saved the request. If the reply is lost use **Try again**
   to reuse its key. **Members notified** acknowledges a queued request only.
   The existing Start call buttons still use the call route.
3. In the second profile choose **Refresh inbox**. Look for one new Group event announcement.
   Reload the inbox and check that the entry persists. A new key requests
   another announcement. The sender should see no new inbox item. On a fresh
   circle, alternate senders to reach five sends in 60 seconds. A sixth
   request should show a wait message (429). Use local demo data only.
4. To exercise mute, removal, expired sessions, a temporary roster failure
   and Chrome on fresh accounts, stop the interactive app first. Run the
   following from the repository root in a fresh PowerShell session.

```powershell
$env:NODE_ENV='test'
$env:CU058_ACCEPTANCE='1'
$env:CU059_RETRY='1'
$env:CU059_BROWSER='1'
pnpm local:up
```

Allow at least a minute for pending recovery. The launcher exits after the
checks. For isolated database tests also set CU059_TEST_URL privately to a
disposable Notifications database and include tests/announcement-inbox.test.ts
in the focused Vitest command above.

The local launcher runs the announcement and reminder pipeline. It uses the
same authenticated Groups eligible-member RPC as Polls for every circle.
Standalone Events persists requests. Run `node announcement-publisher.mjs` in
the Events image alongside the separate Notifications consumer. The existing
poll publisher reads a different table. Follow the [announcement deployment
runbook](../notifications/README.md#staging-event-announcements) for both roles.
Apply Notifications
migrations 003 and 004 after 001 and 002 in its own database. Upgrade all
consumers before enabling updated writers. Review sender-less legacy IDs in
`announcement_sender_quarantine` before any manual recovery. No external provider runs
for announcements.

## Edit or cancel an event

Apply `008_event_changes.sql` and `009_event_update_notices.sql` before starting
this code. The organizer or a circle owner may use both routes. Each needs a 16–512 character `Idempotency-Key`.

`PUT /v1/groups/{groupId}/events/{eventId}` replaces every field. Send the `version`
from the event you loaded.

```json
{"title":"Picnic","startsAt":"2027-01-16T14:00:00+05:30","timeZone":"Asia/Kolkata","place":"Park","reminderMinutes":[15],"version":1}
```

`POST /v1/groups/{groupId}/events/{eventId}/cancel` has no body. Both return the event.

| Answer | Meaning |
| --- | --- |
| 403 `EVENT_MANAGER_REQUIRED` | The caller is neither the organizer nor a circle owner |
| 403 `FEATURE_DISABLED` | An admin turned events off. Edits stop; cancelling still works |
| 409 `VERSION_CONFLICT` | Somebody changed the event first. Load it again |
| 409 `EVENT_CANCELLED` | An edit, answer, call or announcement on a cancelled event |
| 409 `IDEMPOTENCY_CONFLICT` | The key was used for a different change |

Each event in a response has `version`, `canManage` (may this member edit or cancel?)
and, once cancelled, `cancelledAt`. Other current members get one inbox row, **Group
event updated** or **Group event cancelled**. One event sends at most one update
notice per minute; every edit is still saved. The existing announcement worker sends
them; upgrade Notifications before Events so it knows the two new types. See
[lesson 10](../../learning/events/10-edit-cancel.md) for the flow, limits and tests.

## CU-074 group polls

The Events service owns poll creation, listing, details and one replaceable vote
per current group member. The four operations appear in Events Swagger under
`/docs`. Use the existing member Bearer token and a fresh 16–512 character
`Idempotency-Key` for each POST or PUT. Retry an uncertain write with the same
key and body. Reusing a key for a different operation, group, poll or body returns
409. Membership and group-feature availability are checked again on retries.

Create with `{"question":"Where?","options":["Park","Cafe"],"closesAt":"2099-01-01T00:00:00.000Z"}`.
Questions allow 1–200 characters and the 2–10 immutable options allow 1–120
characters each. Leading and trailing whitespace is removed. Options must be
distinct after Unicode normalization and case folding. Use a real future UTC
timestamp with exactly three fractional digits. PUT `.../polls/{pollId}/vote`
with `{"optionId":"<option UUID>"}`. The response includes counts, totalVotes and
only the caller's myOptionId. List accepts limit 1–100 and the opaque nextCursor
from the preceding page. A new vote after the deadline returns 409 POLL_EXPIRED.

The `expired` state is derived from the deadline until the closure worker
freezes the result. CU-123 screens remain a separate task.

Apply migrations/001_events.sql and 002_polls.sql in order to the Events
database. Existing installations apply only 002 after 001. The local launcher
tracks applied files in local_migrations. The Events publisher reads its own
EVENTS_DATABASE_URL and EVENTS_VALKEY_URL. Run `pnpm events:publish` with
.env.events.local configured privately. In the Events container run
`node producer-worker.mjs events` with those environment variables. Realtime's
group-feed worker projects validated poll messages into snapshot invalidations.
The browser can refetch data after receiving an invalidation.

See [lesson 05](../../learning/events/05-polls.md) for the flow and tests.

Set CU074_ACCEPTANCE=1 and NODE_ENV=test before `pnpm local:up` to run the
opt-in synthetic poll journey through local APISIX, Identity, Groups and Events.
The local launcher closes its servers after the check. Docker must first be
able to fetch the stack images, including the existing LiveKit dependency.
This is a local acceptance command, not staging or real-phone evidence.


## CU-075 poll closure

Apply `003_poll_closing.sql` after 002 to the Events database. The migration
records the deployment cutoff once. Polls whose deadlines precede it close
silently. Start `pnpm events:close` with the private Events environment, or run
`node closure-worker.mjs` in the Events container with EVENTS_DATABASE_URL.
Keep the publisher running separately with `pnpm events:publish` and the
Realtime group-feed worker with `pnpm realtime:groups`. The local launcher
runs all three steps.

POST `/v1/groups/{groupId}/polls/{pollId}/close` with a 16–512 character
Idempotency-Key and no body. The active creator or circle owner may close it.
The response is the final poll, including closedAt, result, winnerOptionId and
tiedOptionIds. No votes produces no winner. A tie lists every leading option.
New votes return 409 after closure. Retries reuse the original receipt and
current authorization is checked again.

The poll.closed event triggers live snapshot invalidation. Inbox delivery waits
for Pavi's member-list RPC. No inbox, email or push delivery is implemented
here. See [lesson 06](../../learning/events/06-poll-closing.md).


## CU-060 event from a poll winner

The existing event creation endpoint accepts an optional UUID `sourcePollId`.
The poll must belong to the circle and have a final unique winner. The transaction
locks the poll and creates at most one linked event. Retrying the same request
with the same key returns the saved event. A different attempt after creation
returns 409 `POLL_EVENT_EXISTS`. An unfinished, tied or no-vote poll returns
409 `POLL_WINNER_REQUIRED`. A missing or foreign poll returns 404
`POLL_NOT_FOUND`. Current membership is checked on every request.

Migration 006 adds the nullable link and its unique index. Ordinary events retain
their previous defaults. For a linked event, an omitted reminder defaults to
60 minutes. An explicit empty array disables the reminder. See
[lesson 08](../../learning/events/08-event-from-winner.md) for verification.
## CU-142 personal check

Use two browser profiles with the [member app](http://localhost:5173).
Get each local sign-in code from the [dashboard](http://localhost:5175).
Use nandha.demo@example.test as organizer and pavi.demo@example.test as
recipient. Keep the demo circle unmuted for the first check.

1. In My circles open CircleUp demo, then New event. Only **1 hour before**
   should be selected. Clear it and confirm all choices can be empty.
2. Set the event three minutes ahead in local time. Choose **1 minute before**
   and **At start** only. Save without sending an announcement. Reopen New
   event and confirm the one-hour default is back, then close the form.
3. As recipient open Notifications, load the inbox and record the existing
   Group event reminder count. Refresh just after each deadline. Allow a few
   seconds for polling. Expect one additional entry before start and two total
   by start. Refresh again and confirm the count stays unchanged.
4. For a short catch-up check create another event ten minutes ahead with
   **1 hour before** and **15 minutes before** only. Both are already due.
   Expect one immediate reminder. Repeat with the recipient muted and expect
   no new recipient entry. Restore the original mute setting.

The PostgreSQL restart tests also exercise missed starts, already queued
messages and concurrent recovery. A restart after start must yield no catch-up.
The CU-059 automated command above checks Valkey retry, APISIX and Chrome.
The current roster guard and inbox-only scope apply to reminders.
See [the walkthrough](../../learning/events/02-reminders.md).
