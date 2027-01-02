# Staging: every process and setting

For whoever deploys CircleUp: what must run so that **every** feature works. Read from the code on 29 December 2026. Nothing here has been checked in a real staging environment yet, and the newest Docker images have not been built.

## Rules

1. Deploy **all services together**, from one commit. Basic chat adds a live signal that phone builds from before chat reject. V1 uses the existing message and snapshot signals and adds no further signal.
2. For each service: run the migration, then start the API, then its workers. Groups migration 017 adds `chatEnabled` to all existing policy scopes with chat enabled by default; do not start the new Groups API before it succeeds.
3. Never set `CIRCLEUP_LOCAL`, `CIRCLEUP_LOCAL_MTLS`, `IDENTITY_DEMO_MODE`, `MEDIA_DEMO_MODE` or `REALTIME_LOCAL_FIXTURE`.
4. Build and install the matching phone app after deployment; builds from before chat do not know its signal. Ship the matching web/admin clients for the switch and disabled-chat feedback.

After updating [OpenAPI](openapi.json), regenerate and redeploy the gateway route configuration so the new chat availability endpoint is forwarded to Groups. The Groups API checks membership before returning its enabled state, including when chat is off.

## Processes

Each service has one image. A worker is the same image with another command. The API command is `node server.mjs`.

| Image | Migration | Workers to run beside the API |
| --- | --- | --- |
| identity | `node migrate.mjs` | `publisher.mjs`, `turning-18-worker.mjs` |
| groups | `node migrate.mjs groups` | `publisher.mjs groups` |
| realtime | `node migrate.mjs` | `consumer.mjs` (sign-outs), `group-feed.mjs` (live updates) |
| location | `node migrate.mjs location` | `publisher.mjs location` |
| media | `node migrate.mjs` | `worker.mjs` (photos) |
| notifications | `node migrate.mjs notifications` | All ten in the next table |
| expenses | `node migrate.mjs` | `producer-worker.mjs expenses` |
| calls | `node migrate.mjs calls` | `publisher.mjs calls` |
| events | `node migrate.mjs events` | `announcement-publisher.mjs`, `closure-worker.mjs` |
| admin | `node migrate.mjs admin` | `photo-removal-worker.mjs` |

In Events, do **not** also run `producer-worker.mjs`. `announcement-publisher.mjs` already publishes everything, and only it drops reminders for events that were moved or cancelled.

**Databases that already have tables.** Events, Notifications and Admin had no migration command before. If their SQL files were run by hand, name the last one that was applied, once. The command then records the older files and runs only the newer ones:

```sh
node migrate.mjs events 008_example.sql
```

Use the real name of the last applied file. Naming a file that was **not** applied skips it silently.

### Notifications workers

| Worker | Without it |
| --- | --- |
| `activity-worker.mjs` | No notices for expenses, photos, join requests or invitations |
| `announcement-worker.mjs` | No event announcements or reminders |
| `poll-inbox-worker.mjs` | No "poll closed" notices |
| `payment-reminder-worker.mjs` | No payment reminders |
| `arrival-worker.mjs` | No arrival alerts |
| `adult-notice-worker.mjs` | No "you are now 18" notice |
| `invite-email-worker.mjs` | No invitation emails |
| `browser-push-worker.mjs` | No browser notices |
| `phone-push-worker.mjs` | No Android inbox notices |
| `call-push-worker.mjs` | No closed/locked Android call notices |

## Settings

### Every API that members use

| Setting | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `MEMBER_JWT_PUBLIC_KEY_FILE`, `MEMBER_JWT_ISSUER`, `MEMBER_JWT_AUDIENCE`, `MEMBER_JWT_KEY_ID` | Must match Identity's signing key and names |
| `MEMBER_IDENTITY_TARGET`, `MEMBER_IDENTITY_TLS_DIR` | Defaults: `identity:9101`, `/run/tls` |
| `/run/tls/key.pem`, `cert.pem`, `ca.pem` | The service's own certificate. The gateway must present a client certificate too |

Realtime uses its own `REALTIME_*` names. The key file setting is what turns on real member login.

### Databases and Valkey

| Service | Database setting |
| --- | --- |
| Groups, Notifications | `DATABASE_URL` |
| Identity, Realtime, Location, Expenses, Calls, Events, Admin | `<NAME>_DATABASE_URL`, for example `EVENTS_DATABASE_URL` |
| Media | `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` |

- Name each database `circleup_<service>`, for example `circleup_events`. The migration commands stop if the name is different.
- `EVENTS_VALKEY_URL` is needed by every publisher and by every worker that reads streams. For TLS, add `EVENTS_CA_FILE`, and `EVENTS_VALKEY_CERT_FILE` with `EVENTS_VALKEY_KEY_FILE` if Valkey asks for a client certificate.
- `MEDIA_VALKEY_URL` is where Media publishes. If it differs from `EVENTS_VALKEY_URL`, also set it for `group-feed.mjs`, `activity-worker.mjs` and `photo-removal-worker.mjs`.

### Per service

| Service | Also needs |
| --- | --- |
| Identity | `IDENTITY_OTP_SECRET`, `IDENTITY_JWT_*`, `IDENTITY_WEB_ORIGIN`, `IDENTITY_ADMIN_WEB_ORIGIN`, `IDENTITY_ADMIN_GRANTS_FILE`, `IDENTITY_GRPC_TLS_DIR`, `IDENTITY_GRPC_BIND_ADDRESS`, `BREVO_*` |
| Groups | `GROUPS_IDENTITY_TARGET`, `GROUPS_IDENTITY_TLS_DIR`, `GROUPS_MEMBERSHIP_TLS_DIR`, `GROUPS_ADMIN_ORGANIZATION_TARGET`, `GROUPS_ADMIN_ORGANIZATION_TLS_DIR`, `GROUPS_INVITE_EMAILS`, `MEMBER_WEB_ORIGIN`, `ADMIN_JWT_*` |
| Realtime | `REALTIME_WEB_ORIGIN` (https), `REALTIME_PUBLIC_KEY_FILE`, `REALTIME_TOKEN_*`, `REALTIME_TICKETS_URL`, `REALTIME_REPLAY_URL`, `REALTIME_MEMBERSHIP_TARGET`, `REALTIME_RPC_*_FILE` |
| Location | `LOCATION_GROUPS_TARGET`, `LOCATION_GROUPS_TLS_DIR`, `LOCATION_ARRIVAL_TLS_DIR` |
| Media (API and worker) | `MEDIA_S3_ENDPOINT`, `MEDIA_S3_BUCKET`, `AWS_REGION`, `MEDIA_GROUPS_GRPC_ADDRESS` and its `_CA/_CERT/_KEY_FILE`, `MEDIA_ADMIN_GRPC_ADDRESS` and its files |
| Notifications | `GROUPS_MEMBERSHIP_ADDRESS`, `GROUPS_MEMBERSHIP_TLS_DIR`, `NOTIFICATIONS_GROUPS_TARGET`, `NOTIFICATIONS_GROUPS_TLS_DIR`, `NOTIFICATIONS_LOCATION_TARGET`, `IDENTITY_NOTIFICATION_TLS_DIR`, `MEMBER_WEB_ORIGIN`, `BREVO_*`, `WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_SUBJECT` |
| Expenses | `EXPENSES_GROUPS_TARGET`, `EXPENSES_IDENTITY_TARGET` and their `_TLS_DIR` |
| Calls | `CALLS_GROUPS_TARGET`, `CALLS_CONTROL_TLS_DIR`, `LIVEKIT_API_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `CALLS_SIGNALING_URL` |
| Events | `EVENTS_GROUPS_GRPC_ADDRESS`, `EVENTS_CALLS_GRPC_ADDRESS` and their `_CA/_CERT/_KEY_FILE` |
| Admin | `ADMIN_ORGANIZATION_RPC_ENABLED=1`, `ADMIN_ORGANIZATION_RPC_TLS_DIR`, `ADMIN_PHOTO_PREVIEW_TLS_DIR` |

Notifications runs migration `009_parent_notification_locks.sql` before starting the API. The API uses `MEMBER_IDENTITY_TARGET` and the client certificate files in `IDENTITY_NOTIFICATION_TLS_DIR` for `CheckGuardian`; Identity must include that certificate in `IDENTITY_GUARDIAN_CLIENT_FINGERPRINTS`. Without that RPC path, parent-lock changes return 503. Preference reads also return 503 when stored lock rows cannot be checked, and those rows are left intact.

The OpenAPI contract adds GET, PUT and DELETE routes under `/notifications/children/{childId}/parent-lock`. Regenerate the gateway route catalog from the updated OpenAPI file and deploy those routes with the Notifications API.

### Features that stay off, without an error, until you set them

| Setting | Feature |
| --- | --- |
| `PHONE_PUSH_ENABLED=1` and `FIREBASE_SERVICE_ACCOUNT_FILE` | Android notices |
| `ADMIN_ORGANIZATION_RPC_ENABLED=1` | Assigning a circle to an organization |
| `ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS` (Admin) and `MEDIA_ADMIN_GRPC_ADDRESS` (Media) | Admin sees a reported photo |
| `EVENTS_CALLS_GRPC_ADDRESS` | Start a call from an event |

## Which certificate may call which service

Private calls also check **who** is calling, by certificate fingerprint. Use one client certificate per service and separate several fingerprints with commas.

| Set on | Setting | Put here the certificate of |
| --- | --- | --- |
| Identity | `IDENTITY_GROUPS_CERT_FINGERPRINT` | Groups |
| Identity | `IDENTITY_SESSION_CLIENT_FINGERPRINTS` | Groups, Location, Media, Expenses, Calls, Events, Admin and Notifications |
| Identity | `IDENTITY_GUARDIAN_CLIENT_FINGERPRINTS` | Expenses and Notifications |
| Identity | `IDENTITY_NOTIFICATION_PROFILE_CLIENT_FINGERPRINTS` | Notifications |
| Groups | `GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS` | Realtime, Location, Media, Expenses, Calls, Events and Notifications |
| Groups | `GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` | Notifications |
| Groups | `GROUPS_INVITE_EMAIL_CLIENT_FINGERPRINTS` | Notifications |
| Groups | `GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS` | Expenses |
| Groups | `GROUPS_REPORT_TARGET_CLIENT_FINGERPRINTS` | Admin |
| Location | `LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS` | Notifications |
| Calls | `CALLS_CONTROL_EVENTS_FINGERPRINT` | Events |
| Admin | `ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS` | Media |
| Admin | `ADMIN_MESSAGE_REPORT_CLIENT_FINGERPRINTS` | Groups |
| Admin | `ADMIN_ORGANIZATION_GROUPS_CLIENT_FINGERPRINTS` | Groups |

Admin also needs `ADMIN_REPORT_GROUPS_TARGET` (the Groups private address) and `ADMIN_REPORT_GROUPS_TLS_DIR`. Without them it saves reports without checking the reported ID.

A missing fingerprint looks like a "permission denied" error in the caller's log and a 503 in the app.

## Outside services

### P2 reported messages

Apply Admin migration `004_message_reports.sql` before starting the updated
Admin report listener. Existing migrations and the photo RPC remain compatible.
Set `ADMIN_MESSAGE_REPORT_CLIENT_FINGERPRINTS` on Admin to the Groups workload's
client certificate fingerprint. This is separate from the Media photo allowlist.
The existing `ADMIN_PHOTO_PREVIEW_TLS_DIR`/`ADMIN_PHOTO_PREVIEW_PORT` configure
the shared private listener (default 9111). Groups uses
`GROUPS_ADMIN_REPORT_ADDRESS` and `GROUPS_ADMIN_REPORT_TLS_DIR` (`ca.pem`,
`cert.pem`, `key.pem`). An absent/unreachable gate denies content access.

Both new HTTP paths, `/v1/admin/messages/{messageId}/preview` and `/remove`,
route to Groups (8102) through the OpenAPI gateway inventory. They require a live
admin session and the global reports grant. Admin confirms an open message report
and persists each access receipt before Groups releases content. Removal requires
a reason and uses the existing `chat.changed` outbox signal. The UI then closes
the selected report through the existing Admin decision endpoint. A receipt named
`message.removal_requested` audits authorization, not a claim that a cross-service
deletion has already succeeded. Retrying an already removed message is harmless.

No reporter identity or sender ID is returned in message previews. Cached older
chat pages are invalidated on live refresh so moderated messages do not remain
visible. Local launcher wiring is prepared separately for review; no existing
runtime or database is changed by deploying source changes alone.

| Service | Needed for |
| --- | --- |
| Private S3-compatible bucket | Photos |
| LiveKit with TURN, and its webhook pointed at Calls through the gateway | Calls, also on mobile networks |
| Brevo key and a verified sender | Sign-in codes and invitations |
| Firebase project | Android notices |
| Public HTTPS address | Camera, location and browser notices only work over HTTPS |

[publish-images.yml](../.github/workflows/publish-images.yml) builds and pushes all ten images. The registry needs a repository for each one, including `circleup/admin`.

## Check after deploying

1. `/readyz` answers 200 on every service.
2. Sign in with a real email address on two devices.
3. Create a circle, invite the second person and accept.
4. Send a chat message. It appears on the other device without a refresh.
5. Upload a photo and wait for its preview.
6. Add an expense and look for the notice in the other person's inbox.
7. Create an event with a reminder, and close a poll. Both notices arrive.
8. Share location with an arrival alert.
9. Call each other, once on a mobile network.
10. In the admin site: report and preview a photo, change a rule, assign an organization to a circle.

If a step works except for its notice or live update, a worker, a Valkey address or a fingerprint is missing.


## P1 Android call push

Apply Notifications migration `010_call_push.sql` through the migration command
before starting `node call-push-worker.mjs`. The reserved number is needed for
separate durable logical-call and per-device receipts; the existing email and
inbox receipt formats cannot represent them. No other reservation is consumed.

The worker requires `DATABASE_URL` for Notifications, `EVENTS_VALKEY_URL`,
`GROUPS_MEMBERSHIP_ADDRESS` and `GROUPS_MEMBERSHIP_TLS_DIR` containing `ca.pem`,
`cert.pem` and `key.pem`. Allowlist that workload in Groups' eligible-member RPC.
Broker TLS and certificates follow the existing worker settings; never disable
transport verification outside explicit local fixtures.

`PHONE_PUSH_ENABLED=1` and server-only `FIREBASE_SERVICE_ACCOUNT_FILE` explicitly
enable Firebase delivery. Without them, the local launcher starts no call-push
consumer and the standalone worker fails closed. This preparation does not enable
an existing deployment. Local app startup automatically includes the opted-in
worker, independent of the inbox stream cursors.

Calls now adds optional `callerId`, `calleeId` and `ringsUntil` to `call.ringing`.
Deploy the updated Realtime consumer/schema **before Calls**: old strict schemas
reject these extra fields and can prevent in-app ringing. Then deploy Calls and
the Notifications call worker; older caller-less events are ignored. No new
Realtime signal is added. The call consumer owns
`notifications-call-push-v1` on `calls.events`. It checks current active-circle
eligibility/blocking and preferences, targets only the callee for direct calls,
excludes the caller, skips events with fewer than five seconds left and retains
retryable service failures. Invalid JSON/schema entries are dead-lettered before
ACK; dependency failures remain pending for five-second reclaim. Start the source
worker with `pnpm notifications:calls` (the older `notifications:call-push` alias
also remains available).

Push content contains only generic text, `kind=call` and the expiry. There are no
names, circle IDs, coordinates or invitation tokens. Android uses high priority,
channel `circleup-ringing`, a 60-second ringtone and vibration, and maximum
importance, subject to OS/user
notification and silent-mode settings. A tap reloads authenticated call state;
it does not accept/join a call or authorize access. Provision the Android client
JSON through `CIRCLEUP_FIREBASE_ANDROID_CONFIG` for Mohan's next authorized build.

Up to 20 device claims are committed before parallel provider requests. A crash
after claiming deliberately misses a ring rather than risking a second ring;
only confirmed dependency/provider failures reset their own pending receipts.
Failure to record an accepted send does not reset that claim. Device removal
cascades its receipts. Account erasure anonymizes/ends the call tombstone to block
replay; a once-per-minute sweep removes call headers and receipts older than one
day. Rejected registrations are retained and logged only as a count, never tokens.
Migration 010 has not been applied to existing environments by this work.

Receipts prevent replay of completed call/device deliveries. A network timeout
following provider acceptance can still cause a retry; no exactly-once external
push guarantee is claimed. A notification already dispatched cannot be recalled
when a call ends. End events cancel queued work; TTL never exceeds the remaining
ring window (at most 60 seconds). Physical locked-phone audibility and taps still
require device acceptance; fake Firebase tests are not that acceptance.

When a call ends, `call.ended` lists in `answeredIds` who joined or refused. The
call worker then sends a generic "Missed call" notice to every other phone that
rang. It has the same tag as the ringing notice, so it replaces that notice and
stops a phone that still rings after the caller hung up. It uses the quiet
`circleup-inbox` channel, lasts one day for a phone that is offline, and waits
while a newer call rings on the same phone. Without the list nobody is told. The
app ends its own ringing notice when the member answers or declines, or when the
call is over. No migration is needed;
deploy Realtime and Notifications before Calls, because older ones reject the
new field.

Implementation and synthetic verification:
[Pavi P1/F6 evidence](evidence/pavi/p1-f6-2026-12-29.md).
