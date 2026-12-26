# 12. Mobile call screen

Previous: [Starting calls for events](11-event-calls.md) · [Index](README.md) · Next: [One-to-one calls](13-one-to-one-calls.md)

## Before and after

| Before this work | After this work |
| --- | --- |
| Calls worked only in the browser | The circle screen on the phone can start, join, decline, mute, use the camera, leave and end a call |
| Phone-to-browser media was unverified | Still unverified: the Android build and a real-phone test are both pending |

## Packages and native setup

LiveKit uses native WebRTC code, so Expo Go cannot load it. The app needs a
development build (your own compiled copy of the app). The packages are listed in
[`apps/mobile/package.json`](../../../apps/mobile/package.json) and were
installed in this app using Expo SDK 58.1.3 and React Native 0.88.2:

| Package | Installed version |
| --- | --- |
| `livekit-client` | 2.26.3 |
| `@livekit/react-native` | 3.2.0 |
| `@livekit/react-native-webrtc` | 150.2.0 |
| `@livekit/react-native-expo-plugin` | 1.2.0 |
| `@config-plugins/react-native-webrtc` | 15.0.2 |

Installing them does not prove native compatibility; only an Android build can.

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

## From a button press to sound and picture

The phone reuses the web's call logic. Only the media room and the screen are new.

```text
press "Join" (GroupCalls.tsx)
  -> CallController.join()          shared with the web
  -> Calls service: POST .../join   returns a LiveKit address and token
  -> createNativeRoom().connect()   opens phone audio, then the room
  -> setMicrophone(true), then setCamera(true) for a video call
  -> room events -> controller state -> the screen draws again
  -> CallTile -> VideoTrack         draws the camera picture
```

Remote sound needs no component: once the phone subscribes to another person's
audio, the native WebRTC code plays it.

### The shared parts

The web screen imports CSS, which a phone cannot load. So the sentences and the
ringing timer moved to
[`messages.ts`](../../../packages/calls-ui/messages.ts) and
[`useRinging.ts`](../../../packages/calls-ui/useRinging.ts). The web behaves as
before. A *hook* is a function whose name starts with `use` and that may keep
React state; `useRinging` redraws the screen when the ring time ends.

### The request timeout

React Native may not have `AbortSignal.timeout`, so
[`api.ts`](../../../packages/calls-ui/api.ts) builds the same thing:

```ts
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), milliseconds);
```

An `AbortController` is a remote cancel button: `controller.signal` is given to
`fetch`, and `abort()` cancels the request. The timer is cleared in `finally`,
a block that runs after success and after failure. The 10 seconds cover the
headers and the body, and a cancelled request becomes
`503 DEPENDENCY_UNAVAILABLE`.

### The media room

[`native-room.ts`](../../../apps/mobile/features/calls/native-room.ts) gives the
controller the same `CallRoom` shape as `web-room.ts`. Waiting for the network
or a permission prompt takes time, and the user may leave meanwhile. Each wait
is therefore followed by a check:

```ts
const track = await createLocalAudioTrack();

// The user may answer the permission prompt after leaving the call.
if (closed) {
  track.stop();
  return;
}
```

A *track* is one stream of sound or picture from a device; `stop()` releases the
device. Other rules in the same file:

| Situation | What happens | Why |
| --- | --- | --- |
| Connecting fails | devices and phone audio are closed, the error is passed on | the controller shows "Could not connect" |
| Publishing fails | the new track is stopped and forgotten | the next press can try again |
| Leave is reported twice | the second call reuses the first cleanup | closing must happen once |
| A new room opens while the old one is still closing | only the newest room may stop the audio session | the phone has one audio session |

`??=` in `closing ??= close();` means "call `close()` only if `closing` is still
empty".

### The screen

[`GroupCalls.tsx`](../../../apps/mobile/features/calls/GroupCalls.tsx) creates
the controller for one circle. `useSyncExternalStore` redraws the screen when
the controller's state changes. It asks the server again when the circle gets a
live update or the app returns to the front (`AppState` is `active`).

[`CallTile.tsx`](../../../apps/mobile/features/calls/CallTile.tsx) shows one
person. The room hands it a `VideoHandle`, and the tile gives it a function that
receives the picture:

```ts
video.attach(setTrack);

return () => video.detach(setTrack);
```

The returned function is React's cleanup: it runs when the camera changes or the
tile disappears. The room reuses one handle per camera, so speaking updates do
not make the picture flicker.

[`ConnectedGroups.tsx`](../../../apps/mobile/features/shell/ConnectedGroups.tsx)
passes `Calls={GroupCalls}` to the shared circle screen, which also passes it the
server `origin`.

## Limits

- Calls work only while the app is open on the circle screen. Calls in the
  background, ringing a closed app through push notifications belong to CU-121.
- Leaving the circle screen leaves the call.
- No speaker or camera switch buttons.

## What was verified

On 24 Dec 2026:

- TypeScript checks (mobile and root) and lint of the changed files passed.
- [`mobile-calls.test.ts`](../../../tests/mobile-calls.test.ts) and the calls UI
  and policy tests passed. The mobile tests replace both LiveKit packages with
  fakes, so they check our logic, not real media. The real-services web test is
  skipped unless it is switched on.
- Earlier the same day, two browsers exchanged audio and video in a local call.
  That checks the web path only.

**Still pending:** an Android build and a real-phone test. An earlier
`.\gradlew.bat assembleDebug --no-daemon` stopped before compiling the app
because DNS (the lookup from a hostname to an IP address) could not find
`repo.maven.apache.org`. That says nothing about package compatibility.

## Ringing on every screen

| Before | Now |
| --- | --- |
| A call showed only when that circle was open | A banner appears above every signed-in screen |
| No signal without looking at the phone | The phone vibrates until you answer, decline or time runs out |

[`PhoneRinging.tsx`](../../../apps/mobile/features/calls/PhoneRinging.tsx) uses the
same [`Ringer`](../../../packages/calls-ui/ringer.ts) as the web. It follows all
circles over one live connection and reports which calls should ring now. The
phone adds only what is different: a native banner and vibration.

```tsx
useEffect(() => {
  if (!buzz) return;

  Vibration.vibrate(RING_PATTERN, true);

  return () => Vibration.cancel();
}, [buzz]);
```

`true` repeats the pattern. React runs the returned function when `buzz` becomes
false or the banner goes away, so the phone can never keep vibrating after
sign-out. `buzz` is false during another call.

**Answering, step by step.** Ana's phone shows the inbox. Ben calls from "Hikers".

1. The banner shows "Hikers" and Ana presses **Answer**.
2. The shell stores `{ groupId, callId }`, closes the inbox and opens the circles
   page on "Hikers".
3. `GroupCalls` reads the stored call from `AnsweringCall`, a React *context*: a
   value that every component below it can read without passing it through each
   one. It clears the value and joins.

Clearing first matters. Otherwise the panel would join again each time it is drawn.

The banner sits outside the scrolling page, so scrolling down cannot hide a call.

**Limits:** it rings only while the app is open. A closed or background app needs
push notifications. It vibrates but plays no sound. It has not been tried on a
real phone yet.

## Trying it on a phone

Build a development client, and put the phone and computer on the same Wi-Fi.
The phone must reach the LiveKit signaling address and its media UDP port;
`adb reverse` alone does not carry the media. Then check:

1. Start in the browser, join on the phone, and speak from both sides.
2. Mute each side, then check both pictures in a video call.
3. Decline a call on the phone.
4. Deny the microphone; you should still hear the other person.
5. Leave on the phone; the browser should show that you left.

If the screen crashes on joining with a WebRTC error, check that `setup` is still
the first import in `index.ts`.

## Exercise

1. Why does the `setup` import appear before `App`?
2. In `setCamera`, what would go wrong without the `if (closed)` check?

**Interview question:** how do you stop a microphone staying on when the user
leaves during the permission prompt?
