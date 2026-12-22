# NI-A02 | Member inbox, preferences and guarded delivery runtime

Target `release` from `feat/ni-notifications-completion`.

## Changes
- Show unread counts for loaded pages, deduplicate overlapping cursor pages and retain read state through the authenticated API.
- Confirm full preference replacement and isolate registration of an existing browser subscription. No push provider is selected.
- Open My circles through the existing workspace. Resource-specific deep links remain pending.
- Connect Valkey to the injected delivery worker. Limit mailbox use to test or explicit local development and direct OTP fixtures to tests.

## Review and verification
Run `pnpm check`, `node tests/acceptance/notifications-browser.mjs` with the integrated app running, and `.\tests\acceptance\notifications-live.ps1` with Docker. See [acceptance notes](README.md) for evidence and fixture boundaries. Review the shared workspace provider in member and admin shells.

## Deployment
No schema changes or new dependencies. Leave production delivery disconnected until workload-authenticated Identity resolution, protected invitation content, and approved mail and push adapters exist. No OTPs or original invitation links belong in public payloads. Groups retains token hashes only.
