# 01. Preserve the demo while adding login

[Previous: index](README.md) · [Next: setup and verification](../../apps/mobile/README.md)

Before integration, release displayed synthetic Groups/Maps directly. The login
branch replaced that entry point. Now [App.tsx](../../apps/mobile/App.tsx) keeps
login as the default and preserves the old component in LocalGroupsDemo.tsx:

```tsx
if (__DEV__ && process.env.EXPO_PUBLIC_GROUPS_DEMO === '1') return <LocalGroupsDemo />;
```

The later [Android host and Back navigation guide](04-android-host-navigation.md)
explains how both development-only hosts now pass through one tested selection
function and how production always reaches mobile gateway configuration.

`&&` requires both conditions: a development build and the explicit string `1`.
Returning a React element chooses which screen is mounted. The demo's synthetic
accounts do not establish the login user's membership. Replace this separate demo
with authenticated screen composition only after real Groups/Maps acceptance.

The [API adapter](../../apps/mobile/features/auth/api.ts) now sends this header:

```ts
'X-CircleUp-Client': 'mobile'
```

This object property labels the transport; it does not authenticate the caller.
Identity requires it before verifying an OTP or rotating a refresh credential.
For example, verifying a valid code without it returns 403. Bearer credentials
and backend membership checks remain necessary. The transport test checks the
header on its captured requests. Run `pnpm exec vitest run tests/mobile-auth.test.ts`.
Physical Android acceptance remains pending. Shared native-adapter real-service behavior is covered by the [integrated release checks](../tasks/05-integration.md); CI verifies the
combined code before merge, and its result is reported separately.

[Next: Android location sharing](02-android-location-sharing.md) | [Learning index](README.md)

The auth shell now uses the beige/black palette observed in the approved [mobile prototype](../clients/ui-baseline.md). This changes presentation only; permission handling and login lifecycle remain in their existing controllers. It does not establish complete screen parity or physical-device evidence.

Gateway mode now adds Manage circles and invitations to the existing login shell. It reuses the current LoginController through [controllerMemberSession](../../apps/mobile/features/shell/member-session.ts), with no second sign-in or token store. See the [adapter syntax and flow](../tasks/05-integration.md#mobile-uses-its-existing-login-owner). Existing photo and native-location screens remain in their group slots.

The email step includes the prototype welcome panel and three feature rows. The `array.map()` expression turns each `[title, detail]` pair into a native View: array destructuring names the two values, and `key={title}` lets React identify each row. Group, album and location cards share the observed palette. This is visual structure, not a new permission or API flow.
