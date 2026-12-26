# 02 - Android location sharing (MO-A06)

[Previous: release integration](01-release-integration.md) | [Learning index](README.md) | [Next: image performance evidence](03-image-performance-evidence.md)

## Before and after

| Before | After |
| --- | --- |
| Map slot showed a placeholder | A consent and sharing-control screen mounts in the normal signed-in group |
| Synthetic demo positions only | Real native adapter exists but stays disabled until verified integration |
| Login owned in-memory credentials only | An explicit background share can retain only a bounded access credential in SecureStore |
| Initial permission test only | Permission, expiry and consent generation are checked around every emission |

Pavi's existing demo still uses synthetic accounts/positions. Its Location
service now supports verified member authorization. Real GPS remains disabled
by default until the deployed integration is verified. A separate debug-only
USB exception supports the local gateway for synthetic phone tests; it is not
deployed integration approval or permission to use synthetic demo bearer tokens
with real coordinates. The approved USB tests use actual local Identity sessions,
verified Groups admission and invented account profiles. The feature README lists
the exact enablement conditions; [device evidence](08-android-device-build.md)
records the physical checks and remaining acceptance.

## Debug-only USB gateway exception

The local Android phone has a trusted development CA and USB reverse forwarding
for the local HTTPS gateway. A developer can set this public build-time value
before starting Metro:

```text
EXPO_PUBLIC_LOCATION_USB_TEST=1
```

`EXPO_PUBLIC_*` values are bundled into the JavaScript app. Native code combines
that exact opt-in with React Native's `__DEV__` build flag and the existing
gateway mode plus readiness check:

```ts
const gatewayOptions = (): LocationGatewayOptions => ({
  development: __DEV__ === true,
  usbTest: process.env.EXPO_PUBLIC_LOCATION_USB_TEST === '1',
});
```

`__DEV__` is supplied by React Native and is false in a release bundle. The
gateway validator only accepts HTTPS `localhost:18444` or
`127.0.0.1:18444`, with the exact `/v1` path and no URL credentials, query or
fragment. It does not add an HTTP path or change platform TLS checks. The
integration readiness flag must still equal `1`, and requests still need a
current member bearer credential plus server-side admission.

The same options are passed to the transport and persisted-share checks. This
matters for background work: a share record includes a gateway address, so the
headless task validates that address against the current build before sending
another point. The USB flag itself is not written to SecureStore. A release
bundle therefore rejects a saved loopback share even if someone sets the flag
in its build environment. These checks permit synthetic local phone testing;
they do not establish staging or deployed acceptance.

## 1. Interfaces describe the adapters

An interface is a TypeScript description of the methods an object must provide.
It does not run code by itself. In controller.ts, LocationBridge describes
permission, collection and stop methods. ShareApi describes the service calls.
Tests provide fake objects matching these interfaces; native.ts provides the
actual Expo implementations. This lets us test dangerous timing cases without
asking a phone for its location.

Follow the actual files:
[controller](../../apps/mobile/features/location/controller.ts),
[native bridge](../../apps/mobile/features/location/native.ts),
[background delivery](../../apps/mobile/features/location/background.ts),
[transport](../../apps/mobile/features/location/transport.ts),
[screen](../../apps/mobile/features/location/LocationScreen.tsx).

## 2. Admit the share before starting GPS

The controller uses this order:

```ts
const created = await this.api.start(group, seconds);
```

`await` pauses this async function until the service accepts or rejects the
request. It does not block all JavaScript. Native `bridge.start` happens later.
For example, an expired bearer token makes admission fail; no device watcher
starts. Permission alone does not establish membership or create a share.

The screen asks consent first. Background sharing is a separate switch and the
confirmation explains Android's Settings page and persistent notification.
The native bridge checks for an existing foreground grant before asking Android
to show its permission screen:

```ts
const foreground = await Location.getForegroundPermissionsAsync();
if (!foreground.granted && !(await Location.requestForegroundPermissionsAsync()).granted) {
  return false;
}
```

The bridge checks foreground permission first, then checks and, if needed,
requests background permission. When Android displays a first-time permission
activity, the app can leave the active state. The current consent is then
cancelled before server admission. After the member grants permission, they tap
Start sharing again for a fresh confirmation. If permission was already
granted, the bridge reads that state and does not reopen Android's permission
activity during the confirmation. Durations are one or five minutes, even if a
server policy permits longer.

The screen preserves short, known app guidance for permission, sign-in and
current-share conflicts. Unknown native/provider exceptions use a plain retry
message instead of exposing SDK details in the UI.

## 3. Ignore an old async result

```ts
const version = ++this.generation;
```

`++` increases a number. `version` captures that consent's number. Stop increases
`generation` again. After each permission/network wait, a callback compares its
captured number to the current number. If they differ, it belongs to a cancelled
operation. For example, Stop while POST /shares is waiting cannot result in a
late response starting GPS. A returned server share ID is cancelled instead.

Foreground-only sharing also cancels a start still waiting for admission when
the app backgrounds. Points older than consent, outside valid coordinates or
more than a minute away from the current time are dropped.

The Expo Android options request balanced accuracy, a 10-second interval and a
zero-meter distance threshold in both foreground and background. Expo documents
the distance value as the minimum movement required before reporting; zero
removes movement as a filter, so a stationary phone can still produce callbacks
that observe the local share deadline. Android can throttle or delay requested
updates, so 10 seconds is not a guaranteed schedule. The server expiry remains
authoritative; local service shutdown after expiry depends on a callback.

## 4. Persist a sequence, never a position

The background delivery code does this:

```ts
const next = {...share, sequence: share.sequence + 1};
await this.ports.write(next);
```

`...share` copies the existing metadata properties into a new object. The final
sequence property replaces the old value. Equivalent beginner code would copy
each group/id/token/deadline field by name and then assign a larger sequence.
Neither form includes the position. Persisting first lets a restarted task use
a larger number after a lost HTTP response; the Location service ignores older
sequence values. We keep only the newest native batch position in memory and
drop overlapping sends rather than creating an offline coordinate history.

SecureStore encrypts the background access credential using platform storage.
The record also binds the approved gateway: changing application configuration
cannot forward an old token to another server. Refresh tokens stay in the login
controller and are never exposed to the task. Session-clear listeners invalidate
collection immediately; delayed token refresh cannot restore a logged-out user.

## 5. Stop locally before waiting for the network

The background dispatcher invalidates its generation and aborts in-flight HTTP,
then clears persisted consent and calls native Stop. Only then does it try
DELETE /shares/:id. Offline deletion leaves an in-memory cancellation reference
for retry; it never restarts collection. A native/vault stop failure is visible
as stop-pending, so the UI does not incorrectly promise collection has stopped.

No software test can prove Android vendor process-kill and permission behaviour.
Native SDK mocks verify call ordering and payloads. Hermes export verifies
bundling. Both are useful and neither is on-device acceptance.

## 6. Arrival alerts need a selected pin and fresh consent

The mobile Map screen loads active saved pins through the authenticated
Location snapshot. It keeps only each pin's ID, label and expiry for the
selector; coordinates are not copied into screen state. If there are no active
pins or the snapshot cannot be read, the alert option stays unavailable while
ordinary sharing remains usable.

The screen builds an arrival request only after the member enables the alert
and chooses a pin:

```ts
arrivalAlert = arrivalAlertForSelection(arrivalAlerts, selectedPin?.id);
const audience = arrivalAlert && selectedPin
  ? ' ' + arrivalAlertDisclosure(name, selectedPin.label)
  : '';
await sharing.start(group, seconds, background, arrivalAlert);
```

`arrivalAlertForSelection` returns no request when the switch is off. When it is
on, an absent or invalid pin is an error rather than a default destination. The
separate native confirmation names the destination and explains that the one
in-app notice may go to current eligible group members except the sharer,
respecting mute preferences. The helper adds that audience disclosure to the
ordinary duration and background-sharing explanation:

```ts
arrivalAlertDisclosure(name, selectedPin.label)
```

Only `{ pinId, consent: true }` is sent with share creation. Location snapshots
that pin for the share, so changing a pin later cannot move the destination.
Starting a new share requires a new confirmation. While sharing, the member can
withdraw alert consent without ending location sharing; Stop ends both.

The arrival request type has a UUID pin ID and the literal `true` consent value.
TypeScript's `ArrivalAlertRequest | undefined` means the request is either this
consented choice or absent when the alert switch is off. Background SecureStore
stores only whether the alert is active, not the chosen pin ID or any position.

Expo reports a reading's `coords.accuracy`. The mobile client includes that
number only for an alert-enabled share; the server still rejects stale, missing,
inaccurate or out-of-radius fixes. The independent background switch remains
off unless the member chooses it. Do not read the consent prompt as permission
to collect location before the member confirms and the service admits the share.

Focused mobile verification:

```powershell
pnpm exec vitest run tests/mobile-location.test.ts tests/mobile-location-background.test.ts tests/mobile-location-native.test.mjs
```

These mock-based tests verify request bodies and consent state, not Android
permissions, physical GPS accuracy, app-process death or background delivery on
a real device. Native compilation and phone acceptance remain pending.
The current focused run passed 38/38 tests; mobile TypeScript and targeted lint
also passed. These checks do not substitute for the Android build.

## Run and extend

Use the commands in the [feature README](../../apps/mobile/features/location/README.md).
All new PRs target release. The APP-US-024 mobile consent changes are in draft
PR #97. They remain unaccepted for native/device behavior; deploy or enable only
after verified production integration.

To add a longer duration, first decide how access-token expiry should stop the
share; do not persist a refresh token as a shortcut. To add offline buffering,
revisit the privacy requirement first; there is deliberately no point queue.

Exercise: delay permission resolution in a test, call Stop, then resolve it.
Explain why no PUT should occur. Interview question: why is a generation check
needed even when an HTTP request has an AbortSignal?

Earlier A06 verification on 21 December: 239 tests passed, including 26 A06
tests and two credential-lifecycle tests; lint/types/contracts/builds and
Android/Hermes export passed. Six Android manifest permissions were checked by
Expo introspection. No device location was acquired. Device/deployed acceptance
remains explicitly pending.

## Release integration

Before integration, A06 supplied only the Map slot, while A05 supplied Photos. The combined [application](../../apps/mobile/App.tsx) supplies both to the existing login shell:

```tsx
slots={{
  location: group => <LocationScreen key={group.id} sharing={setup.sharing} group={group.id} name={group.name}/>,
  photos: group => <AlbumScreen key={group.id} group={group.id} client={setup.media}/>
}}
```

Each property is a function that receives the selected group and returns its screen. React's `key` replaces the screen when the group changes. Leaving Map calls its cleanup, stopping collection before the next group can share. The application also disposes its sharing runtime when it unmounts. Realtime's explicit member host remains selectable separately; it does not inherit this Map-slot runtime or its login session.

Location, Photos and group loading all call the controller's shared `renew` method. Its pending promise is keyed by the current session object, so concurrent requests consume a rotating refresh credential only once. A regression test starts all three callers together and verifies one refresh. Location still receives only the bounded access credential; refresh tokens stay inside the auth controller.

Expo configuration retains both location and photo plugins. The lockfile retains all corresponding native modules. These changes require rebuilding the Android client; hosted tests with mocked SDK adapters do not establish a device GPS, notification or background-lifecycle pass. The existing default-off Location integration gate remains in force.
