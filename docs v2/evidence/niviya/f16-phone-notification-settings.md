# F16 — Phone notification setup visibility

## Implemented

`LoginShell` keeps `PhoneNotifications` mounted in gateway mode and passes `visible={inboxOpen && settingsOpen}`. The component still installs notification-tap and before-logout handlers while hidden; only its two setup controls and status text are omitted. OS permission remains explicit opt-in through the visible “Turn on phone notifications” button.

## Verification

- `pnpm exec vitest run tests/notification-preferences-ui.test.mjs`: 19 passed. Component tests cover hidden/visible controls, listener stability across visibility changes, a tap and cold-start response while hidden, device cleanup before logout, and explicit permission request.
- Focused ESLint passed for `PhoneNotifications.tsx`, `LoginShell.tsx`, and the UI test.
- `pnpm typecheck` passed for web and mobile TypeScript.
- No live device, OS prompt, Firebase delivery, or physical phone run was performed; test transport and notification APIs are mocked.

## Changed paths

- `apps/mobile/features/notifications/PhoneNotifications.tsx`
- `apps/mobile/features/auth/LoginShell.tsx`
- `tests/notification-preferences-ui.test.mjs`
- This evidence record and the local ignored lesson under `learning/mobile/`.

Final resumed pnpm check exited0: lint, both typechecks, contracts, production builds and935 tests passed/449 skipped (144 files passed/67 skipped). Skips are not passes. No source change was needed after bc874c6. RealAndroid/Firebase, permission and cold-start acceptance remain pending.
