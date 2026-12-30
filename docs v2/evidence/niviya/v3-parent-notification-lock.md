# V3 — Parent notification lock

Base: `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc` (`origin/docs/audit-learning-cleanup`). Integrated release: `03bbf674a87ddc6caa3ac8bcaad70cb439486fd2`, merged as `e71e44943fae264add38a93825924faf743e5738`. Branch: `feat/niviya-v3-parent-lock`.

Implementation commit: `9e7d856` (`feat(notifications): enforce parent notification locks (V3)`).

Implemented and locally merged with the current release baseline. No deployment or independent peer/device hand check is claimed. The official checklist stays unticked until merged. Main owns publishing and PR creation.

## Behavior

One dated Notifications row belongs to each teen/guardian pair. Parent identity comes from the authenticated principal. Identity's existing mTLS `CheckGuardian` authorizes a current ACTIVE under-18 relationship. Lock changes and preference saves serialize using the same per-teen PostgreSQL transaction lock. Locking also sets saved email/push preferences on without changing muted circles. Removing my row cannot remove another guardian's valid lock.

Fresh Identity checks retire observed inactive/adult rows. An unavailable Identity check returns a temporary error and rolls back; it cannot erase a saved lock or permit an off save. Web and phone show "Locked by your parent" and preserve usable mute controls. Parent status failures show retry instead of claiming unlocked. Session-change guards drop old replies and prevent old-child actions using a new account's token.

## Verification

- Migration runner: upgrade through 008 applied only 009; repeat was a no-op; existing email/push values and muted circles survived the schema upgrade.
- Existing Identity guardian PostgreSQL suite: 13 passed, no skipped tests.
- Real mTLS guardian client suite: 2 passed, including Notifications authorization, stranger refusal, invalid input and Identity failure.
- Notifications PostgreSQL regression run: 50 passed with three stream cases initially skipped for missing Valkey. A subsequent run with disposable Valkey executed those files: 26 passed, zero skips. The three initial skips were not counted as passes.
- Notifications export/erasure database cases: 2 passed; 16 other-service cases were deliberately excluded by the name filter, not counted as passes.
- Focused V3 run after release integration: 71 passed, zero skipped across parent-lock database, notification UI/delivery, export, account erasure and guardian mTLS suites.
- Full `pnpm check` after the final NotificationLock load-state fix: passed lint, server/mobile type checks, contracts, tests and web/admin production builds. Test totals: 152 passed files, 60 skipped files; 1,011 passed tests and 391 skipped tests. Skips are not passes. Notifications database/Valkey and export/erasure gates were enabled. The initial status UI regression was added and passed in this final run.
- Migration 009 upgrade/idempotence, and actual UI test components rendered with synthetic API responses, passed locally. The screenshots below are mocked component evidence, not live account or phone checks.

Only disposable PostgreSQL and Valkey containers were started. Existing environments and all 26 prior worktrees were preserved. Logs are local ignored files under `.tmp/`.

## Limits and follow-up

Account preferences do not grant OS/browser permissions, register devices or guarantee external delivery. Real Android/provider checks, independent review, deployment and merge remain pending.

`CheckGuardian` identifies a parent/child pair, not a link generation. If the same parent is withdrawn and reapproved between checks, without Notifications ever observing inactive status, an old row may count again. Different-parent replacement and observed withdrawal/adulthood are covered. A link-generation contract extension would be needed to distinguish that narrow reapproval case.

Unlocking removes the constraint; it leaves the current on choices saved so the teen can choose what to change next.

## Changed-file inventory

The ignored local teaching guide is `learning/notifications/04-parent-notice-lock.md`, indexed by `learning/notifications/README.md`. It is intentionally not force-added to Git.

- `apps/mobile/features/auth/MobilePreferences.tsx`
- `apps/mobile/features/auth/api.ts`
- `apps/mobile/features/shell/ConnectedGroups.tsx`
- `apps/web/RealtimeMemberApp.tsx`
- `apps/web/features/notifications/Preferences.tsx`
- `docs v2/07-story-evidence.md`
- `docs v2/08-rules.md`
- `docs v2/12-staging.md`
- `docs v2/evidence/niviya/v3-parent-notification-lock.md`
- `docs v2/evidence/niviya/v3-locked-preferences-web.png` (synthetic web UI; mocked transport)
- `docs v2/evidence/niviya/v3-parent-control-web.png` (synthetic web UI; mocked transport)
- `docs v2/openapi.json`
- `packages/browser/api.ts`
- `packages/groups-ui/Family.tsx`
- `packages/groups-ui/NotificationLock.tsx`
- `packages/groups-ui/family-api.ts`
- `packages/notifications/preferences.ts`
- `packages/notifications/usePreferences.ts`
- `scripts/local/app.mts`
- `services/notifications/README.md`
- `services/notifications/migrations/009_parent_notification_locks.sql`
- `services/notifications/src/db.ts`
- `services/notifications/src/erasure.ts`
- `services/notifications/src/export.ts`
- `services/notifications/src/identity-activity-grpc.ts`
- `services/notifications/src/parent-locks.ts`
- `services/notifications/src/routes.ts`
- `services/notifications/src/writes.ts`
- `tests/account-deletion-db.test.ts`
- `tests/member-export-db.test.ts`
- `tests/notification-delivery.test.ts`
- `tests/notification-parent-lock-db.test.ts`
- `tests/notification-preferences-ui.test.mjs`
- `tests/parent-payment-guardian-rpc.test.ts`
- `tests/acceptance/notifications-live.mjs`

## CI fixture correction after PR submission

PR #168 initially passed the main check, Identity, UI, transport and images, but event-delivery failed in the standalone Notifications acceptance fixture: its explicit migration list omitted 009, so the strengthened readiness probe correctly refused the missing table. Added 009 to that disposable fixture. The complete standalone `NODE_ENV=test node --import tsx tests/acceptance/notifications-live.mjs` then passed against a fresh `ni_test` database and isolated Valkey database; focused ESLint and diff checks passed. Production implementation is unchanged. The successful full local check above preceded this fixture-only correction; replacement CI remains pending, not presumed passed.
