# 17. User access and suspension

[Previous lesson](16-teacher-accounts.md) · [Index](README.md)

Imagine two administrators. One can read the directory in India. The other can suspend accounts in India. Each needs their own grant, even after completing MFA. A policy editor with neither grant cannot do either job.

## Follow a list request

Open `apps/admin/features/users/Users.tsx` and find the request.

```ts
const result: unknown = await api('/admin/users?' + query.toString());
```

The browser helper adds the API version and elevated credential. APISIX sends this request to Identity on 8101. In `services/identity/src/admin.ts`, find `userAccess`. It keeps grants shared by the verified token and current operator file. Removing a grant stops future requests. Adding one requires another MFA login.

Read the directory query in `services/identity/src/admin-users.ts`.

```sql
WHERE ($1::boolean OR a.region=ANY($2::text[]))
  AND ($3::uuid IS NULL OR a.id>$3::uuid)
ORDER BY a.id LIMIT $4
```

The first condition checks global access or a matching region. The cursor tells the second condition where the last page ended. The query asks for one extra row to discover whether another page exists. A changed cursor still goes through the first condition. The browser searches only pages already loaded.

## Follow a suspension

The confirmation form creates a key once. A retry sends the same key and reason. PostgreSQL makes requests with the same administrator and key wait for each other. After checking current permission and session validity, Identity can replay the saved result. Changing the target, action or reason with that key produces a conflict.

Find this line in `AdminUsers.moderate`.

```ts
await sessionQueries.revoke(session.id, now, requestId);
```

The account change, session revocations, outgoing revocation records, audit row and saved response share one transaction. A failed write rolls them all back. Login takes a shared lock on the account. If login wins, suspension finds the new session. If suspension wins, login sees the block. Reinstatement leaves every old session revoked.

## Try it locally

1. Start Docker. In a fresh PowerShell at the repository root run the following commands.

```powershell
pnpm local:up
```

2. Open the [local dashboard](http://localhost:5175) and [Admin](http://localhost:5174). Use the first local demo administrator and the dashboard's email and authenticator flows. Keep all codes private.
3. Select Users and Load users. Search by display name, try the status filter and load more pages where available. Choose a disposable local member you control. Check the ID before confirming.
4. Cancel once and verify no change. Enter a harmless test reason, suspend, reload and verify the suspended status. Try that member in a separate browser at [the member app](http://localhost:5173). Fresh sign-in should fail.
5. Reinstate the member. Check that the old session stays invalid and sign in again. Sign out and stop the local app. Close this PowerShell so its demo flags expire.

## Concepts & Architecture Walkthrough

### Authentication vs. Authorization
- **Authentication** proves *who* you are: email OTP verifies your mailbox (`POST /v1/auth/otp/verify`), and TOTP MFA (`POST /v1/auth/admin/session`) elevates that session into a 5-minute `admin+jwt` ES256 token containing `amr: ['otp', 'totp']`.
- **Authorization** proves *what* you may do: `AdminService.userAccess` verifies the token signature, checks the live session and `NOT a.suspended` in PostgreSQL, and intersects the token's `grants` with the operator's live `admin-grants.json`.
- Policy grants (`identity`, `groups`, etc.) never grant `users.read` or `users.moderate`, and `users.read` never grants `users.moderate`.

### JWT Claims & Regional Scope
- Admin tokens expire in ≤ 300 seconds (`exp - iat <= 300`) and include `sub` (user ID), `sid` (session ID), `amr`, `jti`, and `grants` (`{ domain, type: 'global' | 'region', id? }`).
- Regional scope is enforced **on the server** in PostgreSQL (`WHERE ($1::boolean OR a.region = ANY($2::text[]))`) for listing, and under a `FOR UPDATE` row lock for moderation. Out-of-region targets return `404 USER_NOT_FOUND` so admins cannot probe account existence across regions.

### File Roles
- [008_admin_users.sql](../../../services/identity/migrations/008_admin_users.sql): Adds `identity.accounts.suspended`, `identity.user_moderation_audit`, and `identity.user_moderation_idempotency`.
- [packages/member-auth/admin.ts](../../../packages/member-auth/admin.ts): Validates `users.read` and `users.moderate` grants (rejecting `organization` scope for user moderation).
- [services/identity/src/admin.ts](../../../services/identity/src/admin.ts): Elevates MFA sessions and intersects live grants with token claims.
- [services/identity/src/admin-users.ts](../../../services/identity/src/admin-users.ts): Scoped cursor pagination, atomic moderation, row locks, audit insert, and idempotency replay.
- [services/identity/src/sessions/repository.ts](../../../services/identity/src/sessions/repository.ts): Blocks suspended accounts on sign-in (`lockGuardianFacts`), refresh (`lockRefresh`), and Identity session lookup (`find`).
- [services/identity/src/routes.ts](../../../services/identity/src/routes.ts): Exposes `GET /v1/admin/users` and `POST /v1/admin/users/:userId/moderation` with `Cache-Control: no-store`.
- [apps/admin/features/users/Users.tsx](../../../apps/admin/features/users/Users.tsx): Connects the Admin **Users** tab to real APIs via APISIX (port 8101) with loaded-page search/filter, mandatory reason, confirmation, and idempotent retry.

### Totals for the dashboard
`GET /v1/admin/totals/accounts` counts active and suspended accounts for an admin with `users.read`. It uses the same live check of the operator's file as the list. See [the dashboard lesson](../admin/03-dashboard.md).

### Mentor Review Q&A
1. **Why save the audit row inside the same transaction as the suspension?**
   If the process crashes or a query fails after committing the suspension but before writing the audit row, the account would be suspended with no record of who did it or why. One transaction makes account state, session revocation, outbox events, audit row, and idempotency record all-or-nothing.
2. **What happens to already-issued access tokens when a user is suspended?**
   Identity immediately rejects them because `SessionRepository.find` checks `NOT a.suspended` and `s.revoked_at IS NULL`. Downstream services using stateless `PublicActorVerifier` (`groups`, `location`, `media`, `notifications`, `expenses`, `calls`, `events`, and `realtime`) only check the ES256 signature and `exp`, so an already-issued member access token (default lifetime **900s / 15 minutes**, `services/identity/src/sessions/tokens.ts:35`) may remain accepted there until expiry or until Realtime revokes sockets via the `account.revoked` outbox event. Admin elevated tokens expire in **300s / 5 minutes** (`tokens.ts:90`, `packages/member-auth/admin.ts:87`).
3. **Why does `Users.tsx` say search/filter apply to loaded pages?**
   The approved `listAdminUsers` contract only accepts `cursor` and `limit`, not server-side search/status parameters. Labeling the UI explicitly avoids misleading admins into thinking an empty filter means no user exists globally.
4. **Why must `packages/member-auth/admin.ts` deploy before assigning `users.read`/`users.moderate`?**
   Older `PublicAdminVerifier` builds reject any admin JWT containing an unrecognized grant domain with `403 ADMIN_REQUIRED`.

Practice question — Why would saving the audit row after committing the account change leave a gap?

## Personal acceptance record (25 December 2026)

Verified in the isolated `adminusers25` demo environment against `pavi.demo@example.test` (`e8728f68-0440-4fc4-a77a-4fb65d853836`): admin login/MFA, user listing, loaded-page search/filter, empty state, confirmation/reason validation, suspension (3 old sessions revoked + 3 `account.revoked` outbox events published), blocked sign-in/refresh while suspended, reinstatement, and fresh sign-in (1 active post-reinstatement session). Account remains `active`. No OTPs, tokens, or MFA codes are recorded here.

Next — [Verification and rollout](../../../docs%20v2/evidence/niviya/admin-users.md)
