# Notifications acceptance | 22 December 2026

Release base `be358ec`. Local work on `feat/ni-notifications-completion`. The demo uses real local Identity, APISIX and PostgreSQL with seeded notifications and the developer OTP mailbox.

| Tracker | Check | Result and evidence |
| --- | --- | --- |
| NI-A02 | List and mark read | [One unread](inbox.png) became [read after reload](after-refresh.png). Chrome signed in again and checked the same record ID. |
| NI-A02 | Preferences | [Email on and push off](preferences.png). PUT replaces the mute list. No GET exists to show current values. |
| NI-A02 | Device | Disposable PostgreSQL accepted Web Push test data. Chrome had no subscription. No real push sent. |
| NI-A02 | Worker | Disposable Valkey and PostgreSQL exercised reclaim, suppression, retries and stream-to-mailbox processing using test adapters. |
| NI-A06 | Responsive layout | [390 px Chrome](mobile.png) passed horizontal overflow check. No native device or frame-by-frame Figma sign-off. |
| NI-A06 | Navigation | A group notice opens My circles. No approved group detail URL in the notification payload. |

## Regression

NI-A07. Vitest passed 296 tests with 0 failures and 109 skips. Chrome also passed intercepted offline, empty and overlapping cursor page scenarios after the live checks. These synthetic scenarios do not measure live pagination.

## Repeat locally

Run `pnpm local:up` from the integrated root with Docker running. In another terminal run `node tests/acceptance/notifications-browser.mjs`. This changes the third demo member's seeded notice and replaces preferences. It may wait for the OTP cooldown. A repeat run checks the saved state and preserves the original screenshots. Run `.\tests\acceptance\notifications-live.ps1` separately for disposable stores. Stop the app with `pnpm local:down`.

## Dependencies

- Groups must privately map invite ID to member ID and provide authorized, expiring delivery content. A stored hash cannot restore the original link.
- Identity must provide a workload-authenticated private OTP resolver for opaque references. Direct delivery is test-only. The stream host requires a configured mailer and protected resolvers before startup.
- Push needs an approved subscription setup, sender and device lifecycle. Registration alone cannot deliver a message.
- Product and service owners must confirm resource-specific destinations and retrieval of saved preferences. Until then the UI uses the existing workspace and explicit replacement.
