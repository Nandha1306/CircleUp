# 12. Mobile call screen build gate

Previous: [Starting calls for events](11-event-calls.md) · [Index](README.md)

## Before and after

| Before this work | After this work |
| --- | --- |
| Calls worked in the browser; mobile had no LiveKit setup | Mobile has LiveKit dependencies, native plugin configuration and WebRTC registration at app startup |
| Phone-to-browser media was unverified | A two-browser web media check passed; Android compilation and real-device media remain unverified |

## Why Android is the first gate

LiveKit uses native WebRTC code, so Expo Go cannot load it. A development build
must compile before the phone screen is written. The packages are listed in
[`apps/mobile/package.json`](../../../apps/mobile/package.json) and were
installed in this app using Expo SDK 58.1.3 and React Native 0.88.2:

| Package | Installed version |
| --- | --- |
| `livekit-client` | 2.26.3 |
| `@livekit/react-native` | 3.2.0 |
| `@livekit/react-native-webrtc` | 150.2.0 |
| `@livekit/react-native-expo-plugin` | 1.2.0 |
| `@config-plugins/react-native-webrtc` | 15.0.2 |

These are the versions installed into the SDK 58.1.3 / React Native 0.88.2
project. Because the Android compiler dependencies could not be downloaded,
this install does not prove native compatibility.

The Expo plugins add native project settings during prebuild. The image picker
configuration must not set camera and microphone permissions to `false`, which
can suppress those permissions from the whole Android app. The purpose strings
let Expo configure the permissions; Android still displays its own system
permission prompt. The current settings are in
[`apps/mobile/app.json`](../../../apps/mobile/app.json):

```json
"@livekit/react-native-expo-plugin",
"@config-plugins/react-native-webrtc",
[
  "expo-image-picker",
  {
    "photosPermission": "Choose a photo to share with your CircleUp group.",
    "cameraPermission": "Use your camera in CircleUp video calls.",
    "microphonePermission": "Use your microphone in CircleUp calls."
  }
]
```

[`apps/mobile/index.ts`](../../../apps/mobile/index.ts) imports the setup
file before the app component. The first import is a side-effect import: it
runs that file without importing a value from it. This order matters:
the setup registers native WebRTC classes before any call module can create a
LiveKit room.

```ts
import './features/calls/setup';
import './features/location/native';
import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
```

The setup file at
[`apps/mobile/features/calls/setup.ts`](../../../apps/mobile/features/calls/setup.ts)
is intentionally small:

```ts
import { registerGlobals } from '@livekit/react-native';

// LiveKit needs native WebRTC classes before any call code runs.
registerGlobals();
```

The braces in `{ registerGlobals }` select one named function from the package.
Calling `registerGlobals()` installs the native WebRTC runtime classes that
`livekit-client` expects to find. These are working JavaScript classes, not
TypeScript-only types; they are needed when the app creates a room. Without
this call, the shared client cannot find WebRTC implementations on the phone.

## What was verified

Dependency installation completed, and `expo prebuild --platform android
--no-install` generated the native Android project. The native project lives in
`apps/mobile/android/` and is ignored because it can be regenerated from
`app.json` and the package configuration.

The debug build command was run from `apps/mobile/android/`:

```powershell
.\gradlew.bat assembleDebug --no-daemon
```

The Gradle wrapper downloaded Gradle 9.4.1 and started compiling the Expo
autolinking plugins. It then stopped before Android app compilation because it
could not resolve Kotlin compiler artifacts and JavaPoet from Maven Central;
the environment reported `No such host is known (repo.maven.apache.org)`.
The Domain Name System (DNS), which translates a hostname like
`repo.maven.apache.org` into an IP address, could not resolve the host. This is
not evidence that these package versions are incompatible. Retry the command
when Maven Central is reachable. The native
compatibility gate has not passed, so implementation of the media room and
phone screen is still pending.

## Browser call check

On 24 Dec 2026, two isolated Chrome contexts joined the same local call with
fake camera and microphone devices. Both received nonzero audio and video
bytes. Mute and unmute worked in both directions, leaving removed the remote
participant, and ending closed the call. This verifies the existing web call
path only. It does not verify React Native rendering or real phone media.

The focused existing call tests passed: 62 tests across the calls UI, Calls
policy, Events integration and route suites, run with one Vitest worker. Lint,
TypeScript checks and API contracts also passed during full checks. The
production server, web and admin builds passed. Two full `pnpm check` attempts
did not pass because unrelated test suites timed out. The full check is
therefore not green; see the captured run logs under the ignored
`.tmp/cu-120-verification/` folder.

There was no Android device or emulator connected during this work. Once the
native build gate passes, build a development client and test a phone and
browser on the same Wi-Fi network. The phone must be able to reach the LiveKit
signaling address and media UDP port; `adb reverse` alone does not route the
media path.

## Before continuing

1. Retry the Android build and record whether native compilation succeeds.
2. Only after success, connect the shared `CallController` to a native room and
   render the phone call screen.
3. Add room cleanup and timeout tests, then test a real phone against a browser.
4. Keep push ringing and calls while the app is backgrounded in CU-121.

## Exercise

Why does the `setup` import appear before `App`? Trace what would happen if a
screen imported `livekit-client` before `registerGlobals()` ran.
