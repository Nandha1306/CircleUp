# Identity user operations · local PR draft for release

Suggested title — feat(identity): scope the admin directory and suspend or reinstate accounts

## Summary

The Admin MFA shell now opens a paged user directory with display name, ID and status. Search and status filters cover loaded pages. Suspension and reinstatement require confirmation and a reason. There is no new service, user details endpoint, server-side search or group operation.

## Story and acceptance evidence

Story ID awaits Nandha’s confirmation. Keep this draft private until the tracker mapping is resolved.

The local gateway accepted separate read and moderation grants and denied policy-only access. A region could neither see other regions in the list nor distinguish an out-of-region administrator from a missing account. Self-suspension and regional suspension of another administrator were denied. Global moderation of another administrator succeeded.

Concurrent identical submissions and a later retry created one audit record. A changed action with the same key returned 409. Two sessions were revoked with durable outbox records. Sign-in and refresh failed during suspension. Reinstatement left old credentials unusable and fresh sign-in succeeded.

## Changes for consumers

Only listAdminUsers and moderateUser move to Identity on 8101. Groups, reports and audit routing stay unchanged. Existing account revocation events carry the session changes. No new event schema.

1. Apply Identity migration 008. Retain the new tables, suspension flag and audit history.
2. Deploy all Identity instances and every consumer of the shared admin grant validator before assigning either grant. Old verifiers reject elevated tokens carrying the new domains. Confirm all session writers enforce suspension.
3. Switch those two gateway routes, deploy the Admin UI and smoke-test existing MFA and policy access.
4. After approval, provision the minimum required global or regional grants and require fresh MFA. Organization grants for these operations are invalid. No production grants were assigned.

## Validation

Local verification on 25 December 2026 on `feat/admin-users-cu083` (`277d93e` base, uncommitted):
- **PostgreSQL 17-alpine DB suites** (isolated container): **4/4 files, 29/29 passed** (`admin-users-db` 2, `identity-sessions-db` 10, `identity-teachers-db` 4, `identity-guardians-db` 13).
- **Live APISIX + Chrome acceptance** (`ADMIN_USERS_ACCEPTANCE=1 COMPOSE_PROJECT_NAME=adminusers25 pnpm local:up`): printed `PASS APISIX scopes, pagination, retries, audit, revocation and fresh sign-in` and `PASS Chrome MFA, search, cancel, suspend, reinstate, widths and sign-out`. Exited `1` during shutdown (`Provider cleanup failed`) after both `PASS` lines.
- **Full `pnpm check`:** `lint`, `typecheck`, `contracts`, and `build` passed; `vitest run` reported `652 passed | 251 skipped | 2 timed out` (`tests/expense-events.test.ts` passed standalone in `15.1s`; `tests/browser-render.test.ts` passed `7/7` with `--testTimeout=30000`, `5781ms` cold import of `RealtimeMemberApp.tsx`).
- **Personal browser acceptance (25 December 2026, `adminusers25`):** Admin login/MFA, user listing, display-name search, status filter, empty state, suspension confirmation, mandatory reason validation, suspend/reinstate of `pavi.demo@example.test` (`e8728f68-0440-4fc4-a77a-4fb65d853836`), refresh rejection, blocked sign-in while suspended, and fresh sign-in after reinstatement all passed. Read-only DB check confirmed:
  - Account restored to `active` (`suspended = false`).
  - Two `identity.user_moderation_audit` rows (`suspend` at `11:49:30.064282Z`, `reinstate` at `11:53:01.229786Z`) and two matching `identity.user_moderation_idempotency` rows.
  - All 3 pre-suspension sessions revoked atomically at `11:49:30.072Z`; 3 `account.revoked` rows written to `identity.event_outbox` at `11:49:30.064282Z` and published at `11:49:30.116Z–11:49:30.125Z`.
  - One fresh session (`01ad9dd6-571c-4d22-98c5-d367410d4965`) created after reinstatement (`11:53:25.527402Z`) and active.
  - Note: No HTTP server log of the blocked sign-in status code during personal testing was persisted by `app.mts`; automated tests (`admin-users-live.ts` and `admin-users-db.test.ts`) verified exact `403` on sign-in and `401` on refresh during suspension.

**Downstream JWT revocation window:** Member access tokens default to `900s` (15 min) and admin elevated tokens to `300s` (5 min). Identity rejects suspended sessions immediately; downstream services using stateless `PublicActorVerifier` (`groups`, `location`, `media`, `notifications`, `expenses`, `calls`, `events`, `realtime`) may accept already-issued tokens until expiry or asynchronous Realtime `account.revoked` processing.

Earlier local verification on 24 December 2026 (c26ddaa base): The focused Vitest run passed 25 tests across seven files using isolated PostgreSQL and IDENTITY_DB_TEST=1. Coverage includes migration history, sessions, policies, admin origins, MFA and grant validation.

`pnpm check` passed lint, types, contracts, 439 tests and builds on the c26ddaa base. The 195 skips include two CU-113 browser cases added by release since 6386012 (193 skips). Both passed separately in the 60-test isolated parent-linking regression with CU113_BROWSER_TEST=1. The Admin branch adds three ungated tests and no skips. The earlier 6386012 run passed 418 with 193 skipped.

In a fresh PowerShell with Docker and Chrome available, run the following from the repository root.

```powershell
$env:NODE_ENV='test'
$env:ADMIN_USERS_ACCEPTANCE='1'
pnpm local:up
```

The local gateway and Chrome run passed on c26ddaa. The fixture generates synthetic members, uses the local mailbox and temporary MFA provisioning, and restores the operator file. It leaves synthetic records in the local database. Chrome covered login, search, cancel, suspension, reinstatement and logout. Masked screenshots are generated under `.tmp/admin-users` at 320 and 1360 pixels. Attach reviewed images when publishing.

[Learning guide and personal browser steps](../../../learning/services/identity/17-admin-users.md)

## Risks and follow-up

Rollback must preserve suspension enforcement. Remove the grants and disable these routes before reverting UI or verifier changes. Keep Identity suspension checks active. The interface has no grant discovery endpoint. Read-only administrators may see an action that Identity denies. Repeated requests return the original saved response, so reload to see any later changes.

Independent code review corrected the order of scope and administrator checks. Visual review caught a vertical narrow-screen caption. A width assertion now covers it. Personal sign-off, teammate review and CI remain open.

## Review

Reviewer requested — Nandha, pending publication approval.

- [x] Acceptance evidence recorded
- [ ] Local pnpm check passed
- [ ] CI results reviewed
- [x] Secrets and personal data excluded from evidence

## Local tracker draft

Hold until Nandha confirms the row. G Implemented (local). H No. I No. J Task ID and publication approval pending. K Leave blank. O Scoped listing, suspension and reinstatement verified locally. P Confirm mapping, complete personal acceptance, submit for review and await CI. Q See Validation above.
