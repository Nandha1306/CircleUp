# 12. Phone inbox push and invitation links

[Previous: activity notices](10-activity-notices.md) · [Index](README.md) ·
[Mobile setup](../mobile/08-android-device-build.md)

## Before and after

Before, only browser subscriptions received push. Android device tokens could
be registered but had no sender, and invitations had to be pasted manually.
Now an explicitly configured worker sends generic Android inbox notices and
the native app handles `circleup://join#token` at startup and while open.
It also recognizes `/join#g_<token>` circle links and uses the shared-link
preview and join routes after sign-in.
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

## Phone push in the local app

[`scripts/local/app.mts`](../../scripts/local/app.mts) starts the same sender in its own loop:

```ts
const phoneSender = phonePush();

while (phoneSender && !stopped) {
  await sendPhonePushes(phoneSender).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 1000));
}
```

`phonePush()` returns `undefined` unless `PHONE_PUSH_ENABLED=1` and
`FIREBASE_SERVICE_ACCOUNT_FILE` are set (for example in `.env.demo.local`), so the loop
normally never runs. It is created before Docker starts, so a broken credential file stops
`pnpm local:up` early. `.catch` keeps a Firebase outage from stopping the loop.
[`tests/browser-push.test.ts`](../../tests/browser-push.test.ts) checks on PostgreSQL that one
note is sent to a phone once and stays due for the browser. Delivery to a real phone is not tested.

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
Accept or Decline sends a personal invitation response. A shared circle link
shows Join circle and calls the join route; the API can then report an owner or
parent approval wait. Completion and dismissal clear the pending state. The
link token stays in memory and is sent only in the `Invite-Token` header.

```ts
export function circleJoinToken(token: string): string | undefined {
  if (!token.startsWith('g_')) return undefined;

  const value = token.slice(2);
  return /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}
```

The prefix selects the shared-link flow, but the server token is the part after
`g_`. The exact 64-character lowercase hexadecimal check matches the server's
random token format, even if the helper is called with a value that did not come
from the URL parser. The server still enforces membership, age and parent rules.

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

## Preparing Firebase and HTTPS links

The Android client config and server credentials are two different files.
The client file tells the Android build which Firebase app belongs to the
installed Android package. It is bundled into native client resources and is not
a server private key, but this repository still keeps the downloaded file uncommitted. The server file lets the Notifications worker call
FCM HTTP v1. Both must point to the same approved Firebase project.

### Firebase preparation

The checked-in [Expo config](../../apps/mobile/app.json) currently names
`com.anonymous.circleup`. That is the local test package recorded in
[Mobile setup](../mobile/08-android-device-build.md); it is not an approved
Play Store app ID. The generated Gradle files inspected for the repository and
the existing local APK both use that same namespace and application ID. The
APK is only evidence of the current test identity, not of this feature or push
delivery. The app owner must choose the permanent Android package before a
store release.

Ask the Firebase project owner to select an **existing approved project**.
Do not create a project for this setup. In Firebase Console, select that project, open the gear icon, then **Project
settings > General > Your apps**. Reuse an existing matching Android app if one
is registered; otherwise choose **Add app > Android** and enter the exact
approved package name. Firebase cannot rename a registered Android package.
For local testing, the inspected ID is `com.anonymous.circleup`; do not invent
a different ID or treat it as the approved future store identity. Download
`google-services.json` from the matching Android app's settings. The file contains public client setup
values such as `project_info.project_id`, `project_number`,
`client[].client_info.android_client_info.package_name`, and
`mobilesdk_app_id`; it is not the server credential.

Under **Project settings > Cloud Messaging**, confirm Firebase Cloud Messaging
API (HTTP v1) is enabled; the API management link opens the selected project's
Google Cloud API page. Do not enable the retired legacy sender path.
In Google Cloud **IAM & Admin > Service Accounts**, an authorized owner should provision a dedicated service account with the
`roles/firebasecloudmessaging.admin` role. Do not grant broad Editor or Owner
roles. If organization policy allows a JSON key, the server file contains
`project_id`, `client_email`, and `private_key`. To obtain the approved file,
the owner opens that service account's **Keys > Add key > Create new key > JSON**.
Save the downloaded file privately; never paste its contents into chat.
Keep that JSON only on the
Notifications server. If policy forbids downloadable keys, stop at that gate:
the current sender expects a JSON key, and managed identity needs a separately
approved implementation.

The client file is read by `apps/mobile/app.config.ts` from
`CIRCLEUP_FIREBASE_ANDROID_CONFIG` as `android.googleServicesFile`. The
server reads `FIREBASE_SERVICE_ACCOUNT_FILE`. Current code sends directly to
FCM HTTP v1 using the server account; it does not use Expo Push Service. This
path needs no EAS project ID or credential upload, Firebase Auth, Firestore,
legacy server key, APNs credential or VAPID key. The sender reads its project ID from the server JSON, not a separate
`FIREBASE_PROJECT_ID` variable; match it to the client file's `project_info.project_id`.
The client's project number is `project_info.project_number` (the FCM sender ID),
and its Firebase app ID is `client[].client_info.mobilesdk_app_id`. Neither is
the Android package name. The ignore rules cover
`.tmp/`, `.env*`, `google-services.json` and Firebase admin SDK JSON files.

For a later approved local build, the build owner can set the client config
path in that build process only, for example:
`$env:CIRCLEUP_FIREBASE_ANDROID_CONFIG = "D:\cu-phone-push\.tmp\firebase\google-services.json"`.
The server credential belongs at
`.tmp/firebase/fcm-service-account.json`, with Windows access limited to the
operator account and SYSTEM. Do not put either file in source control, mobile
assets, an `EXPO_PUBLIC_*` variable, chat, or an unapproved upload. This direct sender does not need the server key
uploaded to Expo/EAS. Keep
`PHONE_PUSH_ENABLED` unset or `0` during preparation. The
`pnpm notifications:phone-push` command does not load env files itself; the
later authorized worker process must receive `DATABASE_URL`,
`FIREBASE_SERVICE_ACCOUNT_FILE`, and `PHONE_PUSH_ENABLED=1` explicitly.
No service is started by these preparation steps.

Android-restricted Firebase API keys may also need the approved package name
and SHA-1 signing certificate. For a test install, use the certificate that
signs the approved test app. For a Play release, use the **Play App Signing
certificate**, not the upload certificate. A native build and device test are
separate owner-approved steps.

Read the [Firebase Android setup guide](https://firebase.google.com/docs/android/setup),
[FCM HTTP v1 guide](https://firebase.google.com/docs/cloud-messaging/send/v1-api)
and [Expo custom native push guide](https://docs.expo.dev/push-notifications/sending-notifications-custom/)
before the project owner provisions anything.

### HTTPS Android App Links

The implemented parser currently accepts `circleup://join#TOKEN` and the
`g_`-prefixed circle link token. The app
does not yet declare an HTTPS Android intent filter, and no production hostname
has been approved. Do not guess a domain or change the parser until the owner
chooses the exact HTTPS origin.

For the approved host, serve
`https://HOST/.well-known/assetlinks.json` with HTTP 200, JSON content type,
and no redirect. Its Android statement must use the approved package name and
the SHA-256 signing certificate fingerprints for the app that should open the
link. A test host may use its approved test signing certificate; do not add a
debug certificate to a production host without approval. Then add an
`autoVerify` VIEW/DEFAULT/BROWSABLE intent filter for the exact HTTPS host and
`/join` path, and update the parser to accept only that exact approved origin
and path. Keep the invitation token in the URL fragment and preserve the
existing signed-in preview and explicit accept flow. The association file by
itself does not make Android route a link to the app.

The domain can host the association file on any suitable HTTPS web server;
Firebase Hosting is not required. See Android's
[Digital Asset Links setup](https://developer.android.com/training/app-links/configure-assetlinks)
and Expo's [Android App Links guide](https://docs.expo.dev/linking/android-app-links/).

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
unchanged. Both corrections passed hosted CI on `b7077bd` (run `52080441898`). No local
acceptance suite or APK build was repeated. This follow-up changes documentation
only; `git diff --check` passed, and no code tests needed repeating.
