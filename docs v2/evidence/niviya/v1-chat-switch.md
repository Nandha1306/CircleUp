# V1 — Scoped chat on/off switch

Base: `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc` (`origin/docs/audit-learning-cleanup`). Branch: `feat/niviya-v1-chat-switch`. This branch was created independently of V3.

Implemented locally. The official task remains unticked until merged. Independent peer review, hand/device tests and deployment are not claimed. No PR is opened while the lead's base branch is absent from `release`.

## Request and policy flow

Admin policy writes retain the existing scope authorization, required reason, optimistic version, idempotency receipt, audit history and outbox transaction. Current Groups policies have exactly five fields, including boolean `chatEnabled`. Restoring an old four-field historical snapshot defaults only its missing chat field to true; a present invalid field is refused.

Members authenticate and prove active membership in an open circle before chat policy is read. The effective setting uses the circle's trusted database region/organization and the existing organization > region > global scope order. GET, POST and DELETE refuse with `CHAT_DISABLED` when off. Availability remains membership-checked and returns `{ enabled }` without message content.

POST and DELETE hold the shared `groups:scoped-policy` advisory transaction lock. Existing policy writes hold the matching exclusive lock, so queued sends see the committed off setting while unrelated chat writes can proceed together. Switching off does not delete messages. Both clients hide cached content and the composer after the refusal; a successful existing refresh or Try again restores retained content.

Rules maps the Groups switch to `chatEnabled` and keeps other service switches on `enabled`. Editor's existing boolean branch needs no source change and is covered by the UI test.

## Verification

- Production migration runner: a pre-017 database upgraded only with 017; all three policy scopes defaulted chat on, existing numeric settings and history stayed unchanged, and repeating the migration was a no-op.
- Focused chat/policy/UI/integration run: five files, 14 tests passed, zero skipped. Covers direct CRUD refusals, membership privacy, scope precedence, retained messages, admin request replay, old-history restore and a deterministic policy-write/send race.
- Other affected Groups database regressions: 16 cases passed after correcting an existing roster assertion, including scoped admin/organization behavior, roster, join links, teachers and totals. The initial run was 15 passed and one stale assertion failure; that case passed on focused rerun.
- The roster baseline was reproduced without migration 017: two existing invitation notices accompany one membership event. The test now checks the membership event specifically and compares the complete outbox before/after a forced rollback. No roster implementation changed.
- OpenAPI contract revalidation passed after synchronizing current five-field examples and separating legacy historical snapshots. Direct schema checks accepted old history/current booleans and rejected missing current or invalid historical flags.
- Focused typecheck and lint passed. The final serial `pnpm check` passed lint, typecheck, contracts and its test phase: 157 passed files / 52 skipped files; 1,015 passed tests / 367 skipped tests. Skips are not passes. The user requested a stop while production builds were running, so the build and overall check are not claimed passed. An earlier two-worker run had one five-second database migration timeout; that file passed 3/3 serially, and the full serial test phase passed.

No existing environment was restarted. Test databases are disposable; local logs are ignored under `.tmp/`.

## Deployment and limitations

Apply Groups migration 017 before deploying its API. Update current admin clients to send all five fields, and regenerate/redeploy gateway routes for availability. Historical snapshots stay unchanged. Existing pre-chat phone builds still require the matching app update; V1 introduces no new realtime signal.

An already-open screen learns the changed policy on its next request/existing refresh or Try again; V1 does not broadcast a new live signal. Independent hand review and combined release deployment remain pending.

## Changed-file inventory

Ignored local teaching notes: `learning/groups/README.md` and `learning/groups/01-chat-policy-switch.md`; these are not force-added to Git. The lesson explains actual code, TypeScript syntax, migration and request/database flows, plus exercises and mentor questions.
- `apps/admin/features/policies/Rules.tsx`
- `apps/mobile/features/GroupChat.tsx`
- `apps/web/features/GroupChat.tsx`
- `docs v2/03-architecture.md`
- `docs v2/07-story-evidence.md`
- `docs v2/08-rules.md`
- `docs v2/12-staging.md`
- `docs v2/evidence/niviya/v1-chat-switch.md`
- `docs v2/openapi.json`
- `packages/chat-ui/api.ts`
- `packages/chat-ui/useChat.ts`
- `services/groups/migrations/017_chat_policy.sql`
- `services/groups/src/chat-policy.ts`
- `services/groups/src/db.ts`
- `services/groups/src/integration.test.ts`
- `services/groups/src/messages.ts`
- `services/groups/src/policies.ts`
- `tests/chat-policy-ui.test.mjs`
- `tests/chat-ui.test.ts`
- `tests/group-chat-policy-db.test.ts`
- `tests/group-roster-db.test.ts`
