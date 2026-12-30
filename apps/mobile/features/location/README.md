# MO-A06 Android location sharing

Local implementation is complete on feat/mo-a06-background-location, based on
release 223247a. Push/new PR still require Mohan's permission. The earlier
A06 dependency stash remains as a backup; no other feature branch was changed.

The normal signed-in group's Map slot now offers explicit consent, one/five
minute duration, foreground-only or optional background sharing, and Stop/retry.
Leaving the group/tab or signing out stops collection. The development Groups
map remains a separate synthetic example; it never acquires device GPS.

## Configuration and current availability

Requires an Android development build with Expo 58 Location, TaskManager and
SecureStore. Expo Go does not provide Android background task support. App
configuration declares location, background/foreground-service and notification
permissions. Android asks foreground permission first; optional background
sharing explains the Settings transition and requires notification permission
on Android 13+. A visible foreground-service notification says sharing is active.
The native bridge checks existing foreground/background grants before opening
Android permission screens. If Android prompts for a first-time grant, the app
may leave the active state and safely cancel that confirmation; after granting
permission, tap Start sharing again to give fresh consent.

The Location service implements verified member authorization and share admission.
Keep real sharing disabled until DevOps/Pavi confirm the deployed HTTPS gateway,
session and membership integration. The separate local identity fixture is
synthetic only. After the verified handoff, configure:

```text
EXPO_PUBLIC_API_MODE=gateway
EXPO_PUBLIC_API_BASE_URL=https://your-approved-gateway/v1
EXPO_PUBLIC_LOCATION_INTEGRATION_READY=1
```

The flag is configuration, not authorization. The service must still admit a
share with the current bearer session before native collection starts. By
default, local HTTP, loopback/demo configuration and known local identity tokens
are refused. Default configuration shows sharing unavailable and never requests
permission. No synthetic fallback or insecure native TLS bypass is added.

### Opted-in local Android USB acceptance

For a local phone check only, the debug build can use the existing verified
local HTTPS gateway after its public development CA is installed on the phone.
Keep gateway mode and integration readiness enabled, set
`EXPO_PUBLIC_LOCATION_USB_TEST=1` before starting Metro, and use either
`https://localhost:18444/v1` or `https://127.0.0.1:18444/v1` with USB reverse
forwarding. `localhost` and `127.0.0.1` are the only local hosts accepted; port
18444, HTTPS, and the exact `/v1` path are required. HTTP, credentials in the
URL, query strings and local demo tokens remain rejected. Normal TLS certificate
and hostname checks stay enabled.

The exception also requires React Native `__DEV__ === true`; setting the public
flag in a release bundle does not enable local sharing. A saved local share is
checked against the same build-scoped rule by foreground and headless delivery,
so a release build cannot send its stored token to the USB gateway. Remove the
flag when the local acceptance pass ends. This is synthetic local acceptance,
not staging or deployed integration approval.

## Arrival Alerts (APP-US-024)

The Map screen loads the current circle's unexpired saved pins using the signed-in
Location session. The mobile choice contains only the pin ID, display label and
expiry; coordinates stay in the Location response and are not copied into UI
state or SecureStore. An optional switch and destination radio list are separate
from ordinary location sharing.

Starting an alert share shows a second confirmation naming the chosen pin and
explaining that one inbox notice may go to current eligible circle members,
excluding the sharer and respecting mute preferences. The selected pin ID and
explicit consent are sent with share creation. The server fixes the destination
for that timed share. The mobile client sends reported GPS accuracy only for an
alert-enabled share; Location decides whether the point meets the approved
50m-accuracy and 100m distance-plus-accuracy thresholds.

While the share is active, **Withdraw arrival-alert consent** revokes only the
alert; location sharing continues. **Stop sharing** ends both. Background
collection remains a separate, default-off opt-in. For background shares,
SecureStore keeps only an alert-enabled flag; the destination ID and coordinates
are not stored there. The Android build and physical-device acceptance are still
pending; JavaScript tests do not prove permission prompts, real GPS accuracy,
background lifecycle or native behavior.

## Runtime and privacy

- controller.ts: consent generation, admission before collection, permission/
  expiry checks, cancellation of late starts and visible stop-pending state.
- native.ts: Expo permission/watch/service bridge, globally registered headless
  task, serialized SecureStore access, service notification and logout cleanup.
- background.ts: restart-safe sequence persistence and bounded headless delivery.
- transport.ts: verified HTTPS paths and the existing Pavi create/point/stop
  contract, active-pin selection and alert revocation. A stored credential
  cannot be sent to another configured gateway.
- LocationScreen.tsx: consent explanation, controls and lifecycle integration.

Foreground credentials remain in memory. Only an explicitly consented background
share persists a short-lived access token, group/share IDs, gateway binding,
sequence and deadlines in platform SecureStore. No refresh token, coordinate,
email or durable location queue is stored. Sharing is limited to five minutes
and cannot outlive the access token. An expiring session is refreshed only while
interactive; headless tasks never rotate refresh credentials.

The background task sends only the newest valid batch position, drops concurrent
work, rejects stale/pre-consent points and persists its sequence before HTTP.
It checks current permissions and deadlines before emission. Android 13 and
later also require the notification permission to remain granted for background
sharing. The confirmation is invalidated when the screen leaves or the app
becomes inactive. Native collection
stops on errors or withdrawal; consent is cleared before network cancellation.
If offline, Stop remains pending for server confirmation, without resuming GPS.
The next Stop retries cancellation. Explicit Sign out clears local auth state
immediately, stops native collection and waits for the bounded share-stop
request before revoking the login token; a failed stop never blocks sign-out.
Android permission withdrawal and app-kill
behaviour still require device evidence; OS scheduling is not a precise timer.

App startup registers a task handler but never starts/restarts collection.
killServiceOnDestroy is enabled for the service. A headless delivery can finish
only an already-consented, still-valid share. An app restart does not renew its
consent, lifetime or credentials. Force-stop/vendor battery behaviour is a
known native acceptance item, not covered by mocks or a bundle export.

Both foreground and background requests use balanced accuracy, a 10-second
requested time interval and a zero-meter distance threshold. Expo defines the
distance threshold as the minimum movement required for an update; zero avoids
filtering stationary callbacks by distance. Android may still delay callbacks
for power or vendor policy, so the interval is a request rather than a timer.
Timed-share cleanup runs when a callback observes expiry; the server deadline
remains authoritative if Android delays that callback.

## Verification

```sh
pnpm check
pnpm exec vitest run tests/mobile-location.test.ts tests/mobile-location-background.test.ts tests/mobile-location-native.test.mjs
pnpm --filter @circleup/mobile exec expo export --platform android --output-dir ../../.tmp/a06-android-export
pnpm --filter @circleup/mobile exec expo config --type introspect
```

Arrival-alert mobile regression coverage is included in the focused Vitest
command above. The updated focused run passed 38/38 tests, covering active-pin
sanitization, explicit pin-bound consent, accuracy propagation, background
metadata and revocation without ending the share, alongside ordinary
background/stop behavior. Do not treat this as Android device acceptance.

On 21 December, pnpm check passed lint, server/mobile types, contracts, 239 tests
and web/admin builds. A06 contributes 26 controller/background/native-mock tests;
two additional tests cover access credentials, shared refresh and logout races.
The Android/Hermes export passed (618 modules). Expo config inspection verified
POST_NOTIFICATIONS, coarse/fine/background location and both foreground-service
permissions. No APK was built/installed, no device was contacted and no real
position was collected. Native mocks are JS tests to isolate React Native's
global type declarations from server TypeScript; app types still check normally.

Device permission/settings/notification, background delivery, stop/expiry,
process death, accessibility, offline/reconnect and real deployed authorization
remain pending. The APP-US-024 mobile consent changes are included in draft
PR #97; this does not establish native or device acceptance. Mobile testing and
DevOps handoff remain deferred by Mohan, and the tracker must not mark native
acceptance Done.

Read the learning lesson
for code-by-code explanations and before/after flow.

CU-117 lifecycle lesson

## Send my spot once

On Android and in the browser a member can, after confirming, post the current position as one pin.
No live share starts. The pin uses the existing pins route, so it lasts as long as any other pin.

The browser offers 2 or 15 minute shares. The phone stays limited to 5 minutes, and 1 or 8 hour
shares are future work: the default server limit is 15 minutes.

## The signed-in list of shared places

`packages/location-ui/Location.tsx` picks one of three screens:

| The app has | Screen |
| --- | --- |
| A session and a `locationBridge` | `LiveLocation`, the real map |
| A session only (the phone) | `SharedPlaces`, a read-only list |
| Neither (local demo) | `DemoLocation`, the park with made-up points |

The phone used to get the demo park, whose buttons saved made-up positions to the
real circle. In the gateway app, sharing is still done by `LocationScreen` above the list.

```tsx
const data = liveMode ? liveSnapshot : polled;
```

`a ? b : c` picks `b` when `a` is true and `c` otherwise. With the live feed the list
reads the snapshot it is given and never stores a copy, so rows disappear when access
ends. Without a feed it reads every two seconds and clears the list after an error.
`Groups.tsx` also drops the snapshot when another circle is opened.

`geographicMarkersFor` removes ended shares, old points and expired pins.
`mapsLink` turns `{ latitude: 12.5, longitude: 77.25 }` into
`https://www.google.com/maps/search/?api=1&query=12.5,77.25`. The position leaves
the app only when the member taps **Open ... in Maps**.

Limits: the phone could post a pin only from the park, so pins are now posted on the
web only. A real map on the phone is separate, later work, needed once members have
to see positions together rather than one at a time. Not checked on a real phone.
