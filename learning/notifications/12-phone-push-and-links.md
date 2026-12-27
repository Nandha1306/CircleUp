# 12. Phone inbox push and invitation links

[Previous: activity notices](10-activity-notices.md) · [Index](README.md) ·
[Mobile setup](../mobile/08-android-device-build.md)

## Before and after

Before, only browser subscriptions received push. Android device tokens could
be registered but had no sender, and invitations had to be pasted manually.
Now an explicitly configured worker sends generic Android inbox notices and
the native app handles `circleup://join#token` at startup and while open.
Production delivery stays disabled without its configuration gates.

## Separate workers and private content

[Migration 008](../../services/notifications/migrations/008_phone_push.sql)
adds `phone_push_due`. Existing rows start false; new rows default true.
The browser worker continues using `push_due`, so one worker cannot consume
the other's pending work. No migration was applied to a running environment.

From [phone-push.ts](../../services/notifications/src/phone-push.ts):

```ts
if (env.PHONE_PUSH_ENABLED !== '1' || !env.FIREBASE_SERVICE_ACCOUNT_FILE) return undefined;
return new PhonePush(JSON.parse(readFileSync(env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8')));
```

`!==` compares exact values. Both settings are required; a missing setting
returns `undefined` and the worker refuses startup. The JSON file is a
server-only Firebase service account mounted from the secret store. Never put
its contents in the application, repository, logs or review evidence.
The sender obtains an OAuth access token for Firebase HTTP v1 and caches it
until shortly before expiry. It sends fixed text and `{ kind: 'inbox' }` only.
The opened application fetches the current user's inbox through authenticated
routes; names, group IDs, coordinates and invitation credentials never travel
in the push body.

The worker locks a bounded batch with `FOR UPDATE SKIP LOCKED`. This means
another worker skips rows currently being processed. Muted circles, read/old
notices and disabled push preferences are excluded. An FCM `UNREGISTERED`
answer deletes only that exact outdated token. Other failures retain work.
An interrupted batch may retry a previously accepted generic notice; collapse
tags reduce repeated presentation, but this is **not exactly-once push**.
The durable inbox remains authoritative. iOS/APNs and incoming-call full-screen
ringtone delivery remain separate work; APNs tokens are not sent as FCM tokens.

## Native consent, cleanup and deep links

[PhoneNotifications](../../apps/mobile/features/notifications/PhoneNotifications.tsx)
asks permission only after **Turn on phone notifications**. Android channels
are private on the lock screen. Device identifiers live in SecureStore and
tokens are registered over the authenticated devices route. Disable and logout
use the new owner-scoped DELETE; another account cannot delete that row.
The login controller clears its local UI immediately and passes the departing
session token only to its bounded cleanup callbacks. It waits for those callbacks
before server revocation. Device identifiers are stored per account, so cleanup
from one account does not erase another account's registration.

```ts
const token = invitationFromUrl(url);
setPending(token ? { token, request: Date.now() } : undefined);
```

The [parser](../../apps/mobile/features/links/invite-links.ts) accepts only the
custom scheme, exact join host/path, a bounded fragment and no extra URL fields.
The pending token stays in memory while signed out. After sign-in,
[PendingInvitation](../../apps/mobile/features/links/PendingInvitation.tsx)
loads the authenticated preview and displays the circle name. Only pressing
Accept or Decline sends a response. Completion, dismissal and logout clear the
pending state. The link token is never printed or persisted by this flow.
Existing Groups ownership, email, age and parent checks remain authoritative.

## Configuration and review boundary

1. The build owner supplies `CIRCLEUP_FIREBASE_ANDROID_CONFIG` pointing to the
   Firebase Android client configuration for the **agreed app ID**. Its path
   is read by `apps/mobile/app.config.ts`; no credential file is committed.
2. Apply Notifications migration 008 through the approved deployment process.
   Its token uniqueness index intentionally fails if an old database has
   duplicate registrations; review them before migration, never reset data.
3. Mount `FIREBASE_SERVICE_ACCOUNT_FILE`, set `PHONE_PUSH_ENABLED=1` only in an
   approved environment, and run `pnpm notifications:phone-push` (or the
   container's `node phone-push-worker.mjs`). Do not enable it for existing
   preserved environments as part of this change.
4. A later authorized native build is needed for the scheme and notification
   plugin. No APK was rebuilt here. A trusted HTTPS web domain and Android
   assetlinks signing association are still needed for ordinary HTTPS App Links.

Mandatory type/lint/contracts checks are recorded in the PR. Added parser and
generic-payload tests are left for mandatory CI; extra local tests and physical
acceptance were skipped at the user's request. No delivery, phone sound, GPS,
closed-app ringing or physical-device acceptance is claimed.

Exercise: explain why a custom-scheme link must still pass server recipient
checks, and why a generic push must not be treated as permission to join a call.

## Mandatory CI corrections

The first hosted run found the existing immediate-local-logout invariant and a
deletion fixture that reused one Android token for two users. Logout now retains
its immediate local clearing behavior and supplies the departing token only to
cleanup. The account-deletion fixture now uses distinct synthetic device tokens,
matching the new token-ownership constraint. The original deletion assertion is
unchanged. These failures are corrected for the next required CI run; no local
acceptance suite or APK build was repeated.
