# 07 · App icon and splash screen

Previous: [06 · Location lifecycle](06-location-lifecycle.md) · [Learning index](README.md) · [Mobile setup](../../apps/mobile/README.md)

This lesson configures the app artwork through Expo's app configuration. It does not add a timed startup pause or change sign-in. The splash is the operating system's launch image while the native app starts; JavaScript and authentication continue through their normal flow.

## Before and after

| Before | After |
| --- | --- |
| Expo used its default application artwork. | Expo reads the app icon, Android adaptive icon layers and splash artwork from `apps/mobile/assets/`. |
| No splash plugin options were set. | The SDK 58 `expo-splash-screen` plugin uses a 160-point image width and the existing beige background color. |

## Expo configuration

```json
{
  "icon": "./assets/icon.png",
  "plugins": [
    [
      "expo-splash-screen",
      {
        "image": "./assets/splash-icon.png",
        "imageWidth": 160,
        "backgroundColor": "#f5efe5"
      }
    ]
  ],
  "android": {
    "adaptiveIcon": {
      "foregroundImage": "./assets/adaptive-icon.png",
      "monochromeImage": "./assets/monochrome-icon.png",
      "backgroundColor": "#f5efe5"
    }
  }
}
```

`icon` is the full square image used by Expo for the app icon. Android adaptive icons have a foreground and background so Android can crop the shape for different launchers. The monochrome layer supports launcher themed icons. The transparent foreground, monochrome and splash PNGs need alpha transparency; the full `icon.png` remains opaque. Launcher images are 1024 by 1024 pixels; the trimmed splash artwork is 512 by 512. The configured background `#f5efe5` fills space outside the artwork.

`expo-splash-screen` is declared at `~58.0.16`, installed through the SDK-compatible `expo install` command. Its config plugin applies native launch-screen settings during prebuild. A config plugin is a build-time hook; it does not hold the screen open with a JavaScript delay. Expo recommends this approach over legacy splash properties: [SplashScreen configuration](https://docs.expo.dev/versions/latest/sdk/splash-screen/#configuration).

## Source artwork and regeneration

The existing [UI baseline](../clients/ui-baseline.md) establishes beige/black colors and the `circleup.` wordmark. It does not contain an approved downloadable launcher symbol. The open-circle/raised-dot mark in [mark.svg](../../apps/mobile/assets/brand/mark.svg) is a proposed implementation for Niviya's visual review, not a claim that a new logo has been approved.

Run `node scripts/mobile-brand-assets.mjs` from the root to regenerate the PNG files and the [1920×1080 demo title](../../assets/demo/circleup-title.png). It uses the existing Sharp image library and local SVG source, without external images or services. The demo wordmark uses the local Arial/Helvetica/sans-serif fallback; typography may differ when regenerated on another operating system. The mobile mark uses paths and circles, so it has no font dependency.

```js
await sharp(mark).flatten({ background }).png()
  .toFile(fileURLToPath(new URL('icon.png', assets)));
```

`await` waits for the PNG file to finish writing. `flatten` paints transparency with the beige background, producing the opaque square required for the generic icon. Adaptive layers deliberately omit this step because Android provides the background and masks the foreground. The mark stays within the central 66/108 diameter safe zone so it is not clipped by circular launchers. The source has no baked rounded corners.

The splash uses `trim()` to remove launcher padding, then resizes to a transparent 512-pixel canvas. This makes `imageWidth: 160` control the visible launch mark instead of mostly empty padding. The demo title is a static local image for slides; it does not assert any feature or service is available.

## Check the resolved config

Run from the repository root with the project Node 24 runtime:

```sh
pnpm --filter @circleup/mobile exec expo config --type prebuild --json
```

The output should list the four image paths, `imageWidth: 160`, background `#f5efe5`, and splash plugin version 58.0.16. This proves Expo can resolve the configuration and installed plugin. It does not prove how the splash looks on a device. Ask the visual reviewer to inspect the generated brand, then build and launch on the supported Android/iOS devices before claiming device acceptance.

There is no code calling `preventAutoHideAsync` or sleeping during startup. The existing app entry point and authentication state decide when the application is ready. If a later screen must control splash dismissal, document that startup rule separately and test cold launch, resumed launch and authentication failure.

## Verification state

Local checks on branch `feat/cu-108-app-icon-splash`, integrated with release `310e856`:

- `pnpm check` passed: lint, root/mobile TypeScript, contracts (110 paths and 30 event examples), 716 tests passed and 289 fixture-dependent tests skipped, server/web/admin builds.
- `tests/mobile-brand-assets.test.ts` passed all three checks: opaque generic icon, transparent Android layers wholly inside the central mask-safe circle, splash dimensions/plugin references and opaque 16:9 demo title.
- `expo config --type prebuild --json` and `expo config --type introspect --json` resolved plugin 58.0.16, asset paths and native iOS/Android configuration.
- `expo export --platform android --max-workers 1` passed with a 4.4 MB JavaScript bundle. This is a compilation check, not an installable APK or a phone test.
- The generated icon and demo title were visually inspected locally. Niviya's visual review and physical-phone/release-build checks remain pending. Expo Go and a development build do not fully reproduce the release splash screen; validate a release build during the final phone pass.

Mohan authorized committing, pushing and opening a PR after the final review. Visual approval, device acceptance and the Tracker spreadsheet update remain separate.
