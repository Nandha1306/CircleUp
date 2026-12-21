# 01. Preserve the demo while adding login

[Previous: index](README.md) · [Next: setup and verification](../../apps/mobile/README.md)

Before integration, release displayed synthetic Groups/Maps directly. The login
branch replaced that entry point. Now [App.tsx](../../apps/mobile/App.tsx) keeps
login as the default and preserves the old component in LocalGroupsDemo.tsx:

```tsx
if (__DEV__ && process.env.EXPO_PUBLIC_GROUPS_DEMO === '1') return <LocalGroupsDemo />;
```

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
Physical Android and real service acceptance remain pending; CI verifies the
combined code before merge, and its result is reported separately.

[Next: Android location sharing](02-android-location-sharing.md) | [Learning index](README.md)
