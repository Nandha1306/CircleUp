# F15 — Inbox first load

## Implemented

- Web reads on Inbox open/reopen using `WorkspacePageVisible`; phone reads on its inbox-screen mount. Failed reads keep an explicit retry control.
- Both screens prevent overlapping list/read actions. Web queues a current list refresh if Inbox reopens during a write.
- Web response state is tied to the signed-in account/session snapshot. Mobile checks controller identity and the render-captured session epoch before and after token resolution and after each request.
- Existing pagination and mark-one/mark-all-read endpoints remain unchanged.

## Verification

- Parent's browser fixture passed actual Inbox rendering for automatic first load, hidden → reopen refresh, and account-key change, using synthetic API/session responses. The screenshot is not live delivery evidence.
- `pnpm exec vitest run tests/notification-preferences-ui.test.mjs tests/mobile-notifications.test.ts`: 29 passed.
- Focused ESLint passed. Both final typechecks passed within the complete check.
- Final full `pnpm check`: exit 0. Lint, both typechecks, contracts and server/web/admin builds passed. **144 files passed / 67 skipped; 940 tests passed / 449 skipped**. Skips are not passes; unrelated opt-in database, provider and deployed-browser suites remain unverified locally. Latest release remains `03bbf67`.

## Screenshot

![Actual Inbox screen after automatic first load; notification response is synthetic fixture data.](f15-inbox-first-load-web.png)

## Changed paths

- `apps/web/features/notifications/Inbox.tsx`
- `apps/web/RealtimeMemberApp.tsx`
- `apps/mobile/features/auth/MobileInbox.tsx`
- `tests/notification-preferences-ui.test.mjs`
- `tests/acceptance/notifications-browser.mjs`
- `tests/acceptance/inbox-browser.mjs`
- `tests/acceptance/poll-inbox-live.ts`
- `tests/release-member-integration.test.ts`
- `tests/acceptance/browser.mjs`
- `tests/acceptance/events-live.ts`
- `tests/acceptance/event-notify-ui.ts`
- `tests/acceptance/payment-reminders-live.ts`
- `docs v2/evidence/niviya/f15-inbox-first-load-web.png`

The beginner guide is local in ignored `learning/notifications/`; it is not committed.
