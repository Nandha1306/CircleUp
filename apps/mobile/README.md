# Mobile shell and email login — MO-A01

For the current native build/setup continuation, use Android APK build and phone setup. Historical build results below are not current device acceptance.

## Redesign native map

The signed-in Map tab and Today preview now use MapLibre Native 11.5.2 with the
same OpenFreeMap street style as web. The renderer uses authorized snapshots,
removes expired positions and clears markers when hidden. It does not enable a
user-location layer or start GPS collection; the existing consent controls still
own sharing. The list and external Maps actions remain available.

The MapLibre plugin is included in [app.json](app.json). A native development or
release build must be rebuilt after installing this dependency; Expo Go cannot
load it. See the [official Expo setup](https://maplibre.org/maplibre-react-native/docs/setup/expo/).
Current build and device-verification results are recorded in the
[redesign status](../../REDESIGN_STATUS.md); historical results below are not
acceptance for this redesign.

### Windows Android builds

Install **CMake 3.31.6** under Android Studio → SDK Tools → Show Package Details.
The [Windows prebuild plugin](plugins/windows-cmake.cjs) selects it on Windows
unless an explicit project version already exists. Other build hosts keep
Expo's default. This avoids the older SDK Ninja's path-handling failure without
editing dependencies or changing global Gradle settings. Windows long paths
must also be enabled; see [Expo's setup guidance](https://docs.expo.dev/troubleshooting/windows-long-paths/).

From `apps/mobile`, regenerate the Android configuration with
`pnpm exec expo prebuild --platform android --no-install --no-clean --skip-dependency-update 'react-native,react'`.
From `apps/mobile/android`, use a compatible JDK and the installed Android SDK:

```powershell
.\gradlew.bat :app:assembleDebug --no-daemon --max-workers=2 `
  '-PreactNativeArchitectures=arm64-v8a' '-Pkotlin.compiler.execution.strategy=in-process'
```

For an existing generated project that has not run prebuild again, add
`'-Pandroid.cmakeVersion=3.31.6'`. Quote dotted Gradle properties in PowerShell.
This command builds an ARM64 debug APK; it requires Metro to load the app and
does not establish device acceptance or create a signed production release.

App icon and launch screen artwork are configured through [Expo app config](app.json).
See the icon and splash lesson for
asset roles, SDK 58 plugin settings and verification limits. Niviya's visual review
and physical phone/release-build checks are still pending.

Mohan owns this shell; Niviya reviews it. The original shell was developed on
`feat/mo-a01-mobile-login`, based on main `36b9c01`. The current redesign is on
`feat/full-ui-redesign`, based on `release`; see the status above for its scope.
Read [the short study guide](STUDY.md) for the original shell flow and changed-file map.

## iPhone simulator build

The [iPhone simulator workflow](../../.github/workflows/ios-simulator.yml) generates the
native iPhone project on a GitHub macOS machine, installs its CocoaPods libraries and
compiles a Release app for the simulator. It runs on a push to `feat/ios-simulator` that
touches phone code, shared packages or the workflow. The manual button appears only after
the workflow file is on the default branch.

A green run proves that the app **builds for iPhone**. It does not prove that the app
starts or works: nothing is launched in a simulator or installed on a phone, no Apple
signing is used, and no public `EXPO_PUBLIC_*` settings are supplied. It says nothing
about App Store or TestFlight readiness. Phone notices use Firebase on Android only, and
on iPhone the app says so.

## What works

### P3 HTTPS invitation links

Set the public build setting `EXPO_PUBLIC_CIRCLEUP_INVITE_HOST` to the approved
DNS host only, for example `circleup.example` for an isolated test build. Do not
include `https://`, a port, path or wildcard. The Android filter requests
`autoVerify` for exactly `https://HOST/join`; the existing `circleup://join#TOKEN`
scheme remains supported. The token stays in the fragment and in memory while
signing in. HTTPS accepts existing 64-character lowercase hexadecimal personal
tokens and `g_` circle tokens. Other hosts, paths, credentials, queries and ports
are refused. Keep the invitation web origin aligned with the approved HTTPS host.

Public association is external configuration, not completed by this code. The
domain owner must serve `https://HOST/.well-known/assetlinks.json` associating
`com.anonymous.circleup` with the approved Android signing SHA-256 fingerprint.
Mohan obtains it locally with `keytool -list -v` against the approved signing key;
do not send passwords/keys through chat. No fingerprint or ownership is invented.
No association file is deployed before the real host and signing identity exist.

After an authorized build, an approved Android 12+ test device may use the
official plan's example-host check:

```sh
adb shell pm set-app-links --package com.anonymous.circleup 2 circleup.example
adb shell pm get-app-links com.anonymous.circleup
adb shell am start -a android.intent.action.VIEW -d "https://circleup.example/join#SYNTHETIC_TOKEN"
```

Use an actual synthetic token for that run. A forced `approved` state is not
public-domain `verified` evidence. See the [Android verification guide](https://developer.android.com/training/app-links/verify-applinks).
None of these device commands, an APK build or public-domain verification was
performed as part of this implementation.

The member flow requests an email OTP, verifies a six-digit code and opens the
group list. Registration adds display name, birth date, region and explicit
consent/version. Identity decides age eligibility. The controller supports
resend cooldown, failed/expired code feedback, loading/empty/denied/offline
states, retry and cursor pagination. It clears local access immediately on
logout and ignores responses from requests that finish after logout.

Access and optional refresh tokens live only in controller memory. The UI state,
device files and logs do not contain them. Restarting the app requires sign-in.
Persistent sign-in with Keychain/Keystore is a later integration step; do not
substitute AsyncStorage. Expired tokens refresh once when possible, and a 401
after refresh returns to sign-in. A refresh response must rotate the token.
Returning from background refreshes the group snapshot. Server-side auth remains
authoritative; client validation does not grant group access.

The ordinary mobile flow sends `admin: false`. An MFA challenge is not treated
as a session and directs the user to admin sign-in. There is no mobile admin
privilege switch. Email/OTP, refresh and group payloads use the current OpenAPI
contract, and HTTP failures display fixed messages rather than server details.

## Run against the existing mock

Use Node 24 and pnpm 10.28.2. Install from the root lockfile and start the JSON
mock in one terminal, then Expo in another:

```sh
pnpm install --frozen-lockfile
pnpm mock
```

```sh
adb reverse tcp:17880 tcp:17880
pnpm mobile
```

Expo development defaults to `http://127.0.0.1:17880/v1`. Use an Android
development device/emulator with reverse forwarding; alternatively set
`EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:17880/v1` for the Android emulator.
An Expo development build compatible with this repository's SDK/native versions
is required. Do not assume an arbitrary Expo Go version is compatible.

The existing mock accepts any six-digit code and returns a sample session/group.
It sends no email, creates no account, persists no group changes and has no
refresh token in its sample response. The app shows **Demo API** when configured
for mock mode. Do not use the mock as real signup/session evidence.

## Connect real services

Set Expo public configuration before starting/building the client:

```text
EXPO_PUBLIC_API_MODE=gateway
EXPO_PUBLIC_API_BASE_URL=https://your-configured-host/v1
EXPO_PUBLIC_CONSENT_VERSION=v1
```

Optionally set `EXPO_PUBLIC_WEB_ORIGIN` (for example `https://your-web-host`)
so invitation links show a full URL that can be copied and opened. Without it,
the phone shows only the `/join#...` path.

Replace the illustrative host and consent version with agreed deployment values.
All EXPO_PUBLIC settings are included in the bundle: never store secrets there.
Production requires an explicit HTTPS gateway and rejects mock mode, embedded
credentials, query tokens and invalid paths. HTTP is accepted only for local
development mocks. Do not disable certificate checks; device trust/environment
configuration belongs to the gateway handoff.

The base URL already includes `/v1`; API helpers append `/auth/...` or `/groups`.
Mobile uses bearer tokens and JSON refresh tokens, with browser cookies omitted.
Requests have a 10-second timeout. Backend OTP expiry, throttling, session
revocation and membership checks remain the server's responsibility.

## Navigation handoff

Android Back follows the visible shell route: a group tab returns to group
overview, a group overview returns to the circles list, and community management
returns to circles and refreshes them. On the OTP screen, Back returns to email
only while no request is busy; on the root email screen Android keeps its normal
Back behavior. These listeners are removed when their route changes. Host
selection also gates the realtime member and local groups demo flags behind
`__DEV__`, so a production bundle always proceeds through normal mobile config
validation and cannot use either alternate host to skip it.

The signed-in circle screen mounts the album on the first visit to Photos and then
only hides it, like the map. Removing it would run `useAlbum`'s cleanup, which calls
`abort()` and drops the rest of an upload. Leaving the circle or the app still stops
the upload, and the hidden album keeps refreshing.

`features/shell/GroupScreen.tsx` exposes `overview`, `photos` and `location`
render slots. Pavi and the Media owner can supply feature screens using
`LoginShell`'s `slots` prop without replacing authentication. Defaults are empty
shell content, not implemented albums/maps. No fake create/invite/upload actions
are presented. Only a group returned by the authenticated list can be selected.

## Verification and common failures

```sh
pnpm check
pnpm --filter @circleup/mobile exec expo export --platform android --output-dir ../../.tmp/mobile-mo-a01-export
```

Tests cover contract-shaped requests, safe errors, transport timeout, production
configuration, signup/sign-in, OTP failures, refresh/rotation, pagination, offline
recovery and stale responses after logout. Device rendering, keyboard/autofill,
TalkBack, permission prompts and real Identity/Groups acceptance require Android
evidence. A bundle export alone is not a device pass.

On 19 December, `pnpm check` passed with 23 tests (17 mobile and six service
probe tests), contracts, backend/mobile types and web/admin builds. Android
Hermes export passed, and a real HTTP walkthrough against the existing local
mock passed OTP request → verify → group list → logout. The initial commands ran
on installed Node 22.24.0. Verification was then repeated successfully with a
checksum-verified portable **Node 24.24.0**: full `pnpm check`, Android Hermes
export and the local HTTP walkthrough all passed. The installed Node and system
PATH were not changed; the portable runtime stays in ignored `.tmp/node24`.

PR preparation also verified all six application Docker image builds and the
shared gateway transport (41 REST routes, upload bytes, header isolation, edge
TLS, backend mTLS rejection and WebSockets). All eight PR-format validator
self-tests passed, as did the prepared title/body. A test merge with the Media
branch is clean after moving this guide's project README link away from Media's
insertion point. These are local results; publication must trigger hosted CI.

**Mobile testing resumed on 20 December at Mohan's request.** On this separate
feature-branch checkout, Node 24 full checks passed again (23 tests, including
17 mobile tests), the actual HTTP mock sign-in/group-list/logout flow passed,
and the Android Hermes export passed. WHPX hardware acceleration is available.
Official Android tools/CLI were installed; Gradle's interrupted distribution
download was recovered and its official checksum passed. Native APK compilation
started with Java 21 and Node 24, with caches on the project drive.

**Mobile/device testing is Pending again, deferred by Mohan on 20 December.**
The physical Android 36 ARM64 phone was connected and USB-authorized. SDK 37,
NDK 27.1 and the exact required AAPT2 binary were recovered; downloaded React
Native/Gradle/AAPT2 archives passed their published checksums. App/Expo Kotlin
and Java compilation passed. Packaging failed in Expo's Windows CMake/Ninja
build (`build.ninja still dirty after 100 tries`), with long-path warnings under
the deeply nested pnpm checkout. A local Kotlin repository filter was used to
avoid failed Google Maven lookups; package versions were unchanged. The SDK 37
AAPT2 override was tried, then the exact AGP binary was recovered for the final
attempt. These build-only experiments remain in ignored `.tmp`.

No APK installation or native UI pass is claimed. A proposed move to a shorter
test path failed before moving anything; the worktree is still in its original
location. Build daemons, local API/Metro servers and emulator downloads are now
stopped. Resume with a shorter Windows build path or a supported CMake/Ninja
configuration, then build/install and collect actual device evidence.
The partial emulator download is retained for later reuse. Native UI,
keyboard/autofill, TalkBack, lifecycle and performance stay Pending.
Identity and Groups remain starter handlers; real HTTPS gateway/test-OTP access
is needed for integrated acceptance. Mohan confirmed no DevOps handoff exists
yet. New test notes/tracker changes stay local; no push or PR is authorized.

Expo generates `apps/mobile/android/` from the app configuration for local
builds; that directory is ignored. Keep generated caches and debug signing
material out of commits. With an installed system image, create/start an Android
emulator in Android Studio, check `adb devices`, then run the local mock and
`pnpm --filter @circleup/mobile exec expo run:android`. Use the documented reverse
forwarding and compatible SDK/native versions. Capture device evidence only
after the app is installed and the flow has been exercised on that device.

If the mock cannot be reached, check port 17880, reverse forwarding and the base
URL. If configuration is rejected, supply a valid `/v1` URL and restart Expo to
replace bundled settings. Expired OTPs need a fresh code. Server sign-out failure
still clears local tokens and reports that revocation was not confirmed.

MO-A06 adds the normal Map-slot sharing controls. See [the run guide](features/location/README.md) and learning lesson. Default-off real GPS, native/deployed acceptance pending.

MO-A05 adds the Photos slot: see [the album guide](../../services/media/album/README.md). Native picker/share/device evidence remains pending.


### Onboarding recovery

After a valid code, Identity may request a registration profile or reject the
birth date under the current age policy. Complete the profile and consent to
retry the unconsumed challenge. Expired codes can be resent after cooldown.
Identity owns eligibility and the locked birth date. The current registration
contract has no student/teacher type. See the onboarding lesson
for the flow and verification limits.
