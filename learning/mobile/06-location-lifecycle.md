# 06. Location lifecycle (CU-117)

For the prepared two-phone validation steps and evidence fields, use the
[Pavi/Mohan Android handoff](../../docs%20v2/team-tasks/pavi-mohan-android-acceptance-2026-12-26.md).
That checklist is not a device pass: it requires an existing installable artifact,
a trusted device-reachable gateway and physical Android evidence. No compilation
retry or production behavior change is part of the handoff.

[Previous: onboarding recovery](05-mobile-onboarding.md) | [Next: app icon and splash screen](07-app-icon-splash.md) | [Learning index](README.md)

## Before and after

| Before | After |
| --- | --- |
| Background permission was checked after starting | Android 13+ notification permission is also checked before background delivery |
| A native confirmation could outlive its screen | Leaving or backgrounding invalidates the pending confirmation |
| A foreground start could wait during cleanup | Backgrounding cancels that preparation before it requests permission |

The [native bridge](../../apps/mobile/features/location/native.ts) uses this check
for both the interactive controller and the headless dispatcher.

~~~ts
if (!background) return true;
if (!(await Location.getBackgroundPermissionsAsync()).granted) return false;
return Number(Platform.Version) < 33 ||
  await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
~~~

`await` waits for the operating system result. The `||` operator returns true
on older Android versions without asking for the Android 13 runtime permission.
On Android 13 or later, a denied notification permission makes the background
check false. The dispatcher then stops and clears consent before sending another
point. Foreground sharing does not require notification permission.

## Confirmation lifetime

The [confirmation helper](../../apps/mobile/features/location/confirmation.ts)
returns a number when the screen opens an alert. The [screen](../../apps/mobile/features/location/LocationScreen.tsx)
captures that number in the Continue callback.

~~~ts
accept(ticket: number, active: boolean) {
  if (!this.pending || ticket !== this.generation) return false;
  this.cancel();
  return active;
}
~~~

A TypeScript parameter annotation describes the expected value. The generation
changes when the alert is cancelled. If alert 1 returns after the screen leaves,
its number no longer matches. A second acceptance also fails because the first
one cleared the pending alert. A fresh alert can be opened when the app is active.

After explicit consent, Android may open Settings for background permission.
That transition is allowed for a background share. Foreground-only starts are
cancelled when the app backgrounds, including while start preparation waits.
Server admission still precedes native collection. The verified gateway flag
defaults off and the native duration remains at most five minutes.

## Verification

~~~sh
pnpm exec vitest run tests/mobile-location.test.ts tests/mobile-location-background.test.ts tests/mobile-location-native.test.mjs tests/mobile-location-confirmation.test.ts
~~~

These tests use synthetic SDK adapters and exercise permission withdrawal,
foreground and older Android permission behavior, and stale confirmations.
They do not establish Android device behavior. Real permission settings,
notification visibility, process death and deployed authorization still need
device and integration evidence. iOS acceptance remains outside this change.

Local verification on 24 December 2026 passed: 34 focused tests; `pnpm check`
(lint, web/native types, contracts, 464 tests passed, 201 opt-in infrastructure
tests skipped, and production builds); and Android export with a 1.9 MB Hermes
bundle. Export used the non-live gateway example `https://gateway.example.invalid/v1`
without enabling real location integration. These checks do not collect real GPS
or prove device acceptance. The existing LiveKit chunk-size warning is non-failing.

Exercise: open an alert, background the app, then try Continue. Explain why the
old ticket cannot start a share.

Before publication, release 8d6a151 (including CU-112 and Events API changes) was integrated. The final test run passed 473 tests with 206 opt-in infrastructure tests skipped, and Android export passed again. No native-location merge conflicts occurred.
