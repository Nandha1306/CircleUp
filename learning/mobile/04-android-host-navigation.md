# 04. Android host and Back navigation

[Previous: image performance evidence](03-image-performance-evidence.md) | [Learning index](README.md) | [Next: onboarding recovery](05-mobile-onboarding.md) | [Mobile setup](../../apps/mobile/README.md)

## What changed

Source: [host selection](../../apps/mobile/features/hostSelection.ts),
[Back policy and listener](../../apps/mobile/features/auth/backPolicy.ts),
[login shell](../../apps/mobile/features/auth/LoginShell.tsx) and
[group screen](../../apps/mobile/features/shell/GroupScreen.tsx).

| Action | Before | After |
|---|---|---|
| Alternate host flag in production | Realtime entry could replace normal configuration handling | Both alternate hosts require development mode |
| Android Back in a group tab | No shell route handling | Return to overview, then circles |
| Android Back during OTP | No shell route handling | Idle returns to email; busy consumes Back without changing the request |

`App.tsx` now uses a small pure function to select its host. The realtime member
screen and local groups demo can only be selected when `__DEV__` is true. In a
production build either environment flag is ignored, so `App` still constructs
`mobileConfig` and displays the existing setup error if the required HTTPS
gateway settings are invalid. The valid configuration continues through the
ordinary LoginShell and API setup.

```ts
export function selectMobileHost(isDevelopment: boolean,
  realtimeMember: string | undefined, groupsDemo: string | undefined) {
  if (isDevelopment && realtimeMember === '1') return 'realtime-member';
  if (isDevelopment && groupsDemo === '1') return 'groups-demo';
  return 'gateway-app';
}
```

The boolean must be true as well as the string flag matching `1`. This keeps
test/demo shortcuts from replacing production configuration validation. The
helper is pure: the same three inputs always produce the same host, which makes
the production bypass constraint straightforward to test.

## Hardware Back behavior

`BackHandler.addEventListener` registers a callback for Android's physical or
system Back action. Returning `true` means this screen handled the event;
returning `false` would let another handler or the operating system continue.
The auth shell does not register a handler on the root email or circles screen,
so Android handles Back there. A busy OTP request consumes Back without editing
the email or interrupting the current request.

`backAction` describes route outcomes in plain data. `subscribeBack` connects an
outcome to a platform listener and returns the platform subscription for cleanup.
`LoginShell` applies idle OTP by clearing the code and asking the existing
controller to edit the email; community management closes and refreshes groups.
Busy OTP uses an `ignore` action: the event is consumed, but no auth state is
changed. `GroupScreen` owns both selected-group routes: a tab returns to overview
and overview returns to circles. The parent shell does not install a competing
listener while a group is selected. React effect cleanup removes subscriptions
as the route or tab changes and on unmount.

```ts
if (action === 'default') return undefined;
return addListener(() => {
  if (action !== 'ignore') handlers[action]?.();
  return true;
});
```

This excerpt from `subscribeBack` distinguishes leaving Android in control
(`default`) from consuming a busy event (`ignore`). `handlers[action]?.()` calls
the matching callback when one exists. The returned subscription has a
`remove()` method, which the screen's effect cleanup invokes. Only the selected
group screen installs its group handler; this avoids depending on the order in
which parent and child effects register listeners.

When a group refresh removes the selected group, the shell clears the stale
selection and returns to circles. Existing `state.screen` transitions still
clear group/community selection after sign-out and preserve the controller's
signup/logout reset behavior.

## Verification

The focused unit test checks production host selection and invokes registered
back callbacks, including route actions, cleanup, busy OTP consumption and the
unhandled root email case:

```sh
pnpm exec vitest run tests/mobile-host-navigation.test.ts
```

On 24 December 2026, frozen offline dependency installation passed. The focused
host/auth/adapter run passed 29 tests. `pnpm check` passed lint, web/native types,
contracts, 420 tests and production web/admin builds; 193 infrastructure-dependent
tests were skipped. No Android device or emulator is connected in this session,
so hardware Back behavior has not been accepted on-device. These changes complete
a bounded CU-110 host/navigation increment, not full mobile acceptance.

## Android export and shared imports

The actual Android export initially failed because shared TypeScript files use
Node ESM specifiers such as `./transport.js`, while Metro bundles the `.ts`
sources. [metro.config.cjs](../../apps/mobile/metro.config.cjs) first tries normal
resolution. If a relative `.js` specifier cannot resolve, it retries without
the extension so Metro can select the source and platform extension. Package
imports and successfully resolved JavaScript modules retain normal behavior.

```js
try {
  return context.resolveRequest(context, moduleName, platform);
} catch (error) {
  if (!moduleName.startsWith('.') || !moduleName.endsWith('.js')) throw error;
  return context.resolveRequest(context, moduleName.slice(0, -3), platform);
}
```

`catch` receives a failed resolution; `throw error` preserves failures outside
the supported fallback. `slice(0, -3)` removes the final `.js`. This stays inside
the mobile build configuration and does not rewrite shared service imports.
After this change, Android export passed with 674 modules and a 1.9 MB Hermes
bundle at `.tmp/cu110-android-export`. The command used gateway mode and the
non-live example URL `https://gateway.example.invalid/v1`; it proves bundling,
not gateway connectivity, an APK build, installation or device acceptance.

Before acceptance, install a development build on a phone and test OTP Back
while idle/busy, Photos/Map → overview → circles, community → circles, sign-out,
group removal and normal Android Back on root screens. Repeat location-stop
and album flows to verify navigation preserves their existing lifecycle rules.

Before publication, release c26ddaa (including CU-113) was integrated. The waiting screen leaves Back to Android. The integrated full test run passed 441 tests with 195 opt-in infrastructure tests skipped; Android export passed again with its parent-linking screens included. Physical-device acceptance is still pending.
