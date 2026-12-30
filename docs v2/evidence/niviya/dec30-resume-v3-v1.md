# Resume on 30 December — V3 and V1

Paused at the user's request on 29 December 2026. Do not restart the investigation or touch the original 26 worktrees. There are now 28 worktrees; the original ten dirty worktrees retain their existing change sets. The earlier chat summary saying eleven dirty worktrees was a counting error.

## V3

- Worktree: `C:/project/CircleUp/Niviya-V3`
- Branch: `feat/niviya-v3-parent-lock`
- Commits: `9e7d856` implementation; `54d7fb6` documentation.
- Verified: full `pnpm check` passed with max 2/min 1 Vitest workers; 1,002 tests passed / 391 skipped. Focused Identity guardian DB 13/13, Notifications DB/streams, UI, concurrency, migration upgrade and lifecycle checks passed separately. Skips were not counted as passes.
- Evidence/inventory: `docs v2/evidence/niviya/v3-parent-notification-lock.md` in that worktree.
- Ignored local teaching notes: `learning/notifications/README.md`, `04-parent-notice-lock.md`.
- Limitation: CheckGuardian identifies a parent/child pair, not a link generation; the same parent withdrawn/reapproved entirely between checks may reactivate the old choice. This is documented. Permissions/provider delivery and human/device review remain separate.

## V1 checkpoint

- Worktree: `C:/project/CircleUp/Niviya-V1`
- Branch: `feat/niviya-v1-chat-switch`, independently based on `fac3028`, without V3 commits.
- Implementation, migration 017, tests and documentation are saved in the checkpoint commit containing this note.
- Focused chat/policy/UI/integration: 14/14 passed, no skips. Other affected Groups DB cases: 16/16 passed across focused runs. Production migration upgrade/repeat checks passed.
- Final serial full test phase: 157 files passed / 52 skipped; 1,015 tests passed / 367 skipped. Lint, typecheck and contracts passed. The user stopped work while production build was running: **build and overall pnpm check are not verified**.
- The active check process tree was stopped. Logs remain ignored at `.tmp/v1-check.log` and `.tmp/v1-check-first.log`.
- OpenAPI examples now include the fifth field; historical snapshots have a separate schema allowing the absent old field. Contract validation and direct AJV current/history checks passed after that doc correction.
- A pre-existing roster test assumed the outbox contained only membership rows. Baseline reproduction without migration 017 showed two invite notices plus membership. Only its assertions changed; no roster implementation changed.
- Evidence/inventory: `docs v2/evidence/niviya/v1-chat-switch.md`.
- Ignored local teaching notes: `learning/groups/README.md`, `01-chat-policy-switch.md`.

## Tomorrow

1. Read AGENTS.md and the official remaining-work README, then niviya.md. Read this note and both evidence records; do not redo completed exploration.
2. Finish V1 production build verification. `pnpm build` was interrupted. After it passes, decide whether any changes require rerunning focused checks; the full test phase already passed. Record actual results and make a final documentation/verification commit.
3. Disposable PostgreSQL container `circleup-niviya-v3-test` is on localhost port 55439. Databases include `circleup_v1_test`, `circleup_v3_test`, `circleup_groups`, `circleup_identity` and `circleup_notifications`. Disposable Valkey `circleup-niviya-v3-valkey-test` is on localhost 56379. They were left intact on pause; no existing environment was restarted. Recreate disposable services if Docker has removed them.
4. For V1 tests use `GROUPS_TEST_URL=postgres://postgres@127.0.0.1:55439/circleup_v1_test` and `VITEST_MAX_FORKS=1`, `VITEST_MIN_FORKS=1`, `VITEST_MAX_THREADS=1`, `VITEST_MIN_THREADS=1`. The separate admin/organization cases used `GROUPS_DB_TEST=1` and the migrated disposable `DATABASE_URL=postgres://postgres@127.0.0.1:55439/circleup_groups`.
5. Fetch origin base and release, and confirm base ancestry before PRs. Latest verified base was `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`; release `c0b961d824e51806f43cf753bbdac114ca105fef`. Base was not merged into release, so **no push or PR was made**. Follow official reviewers and PR format only after the lead merges the base. Never push to the base.
6. Keep learning files ignored. Use only Notifications 009 and Groups 017. Keep future tasks separate and respect the 31 December noon IST feature freeze.
## Resumed 30 December

The original checkpoint above remains historical. Base fac3028 is now merged into release 03bbf67. V1 integrated release in 28afe91 and corrected retry handling in 0ad674d. Its complete pnpm check passed: 1,023 passed / 367 skipped, including server/web/admin builds. Nine relevant skipped admin/organization cases passed separately on a disposable database, as did four chat/roster integrations. See v1-chat-switch.md for the skip audit and synthetic UI evidence. V3 final regression verification is tracked in its own evidence.
