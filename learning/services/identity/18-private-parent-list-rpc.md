# 18 · Private current-parent lookup for Expenses

Previous: [17 · Admin users](17-admin-users.md) · Next: [19 · Turning 18](19-turning-18.md)

The parent payment screen needs the identities of the signed-in teen's active linked parents. It does not need emails, birth dates, link history, or a general profile endpoint. Identity already owns the guardian-link database, so Expenses asks Identity through its private mTLS `GuardianshipService` rather than opening Identity tables.

## Service query

`GuardianService.parents(childId)` uses `openLinksFor(childId)`, then applies the same under-18 and `ACTIVE` relationship rules used by the existing guardian overview. It returns an id and display name only. A missing account, adult child, missing guardian id, or non-active link cannot authorize payment requests.

```ts
const { account, links } = await this.repository.openLinksFor(childId);
const now = this.now();
if (!account || isAdult(account.dateOfBirth, now)) return [];

return links.flatMap(link =>
  link.childId === childId && link.status === 'ACTIVE' && link.guardianId &&
  !isAdult(link.childBirthDate, now)
    ? [{ id: link.guardianId, displayName: link.guardianName || link.guardianId }]
    : [],
);
```

The non-null filter is important because pending and historic link rows may have no approved parent id. The returned name has a stable id fallback, so an approved link is still usable if an account has no display name.

## Separate workload permission

The Identity listener checks the peer certificate fingerprint before each Guardian RPC. `guardianAuthorized` adds the explicitly configured Expenses workload fingerprint to the existing Groups fingerprint for `GuardianshipService` only. The Profile, Session, and join-eligibility services keep their own authorization callbacks. This keeps a parent-list permission from becoming general Identity access.

`IDENTITY_GUARDIAN_CLIENT_FINGERPRINTS` is a comma-separated allowlist for deployments where Expenses uses its own workload certificate. Invalid fingerprints fail startup. Local fixture mode may use its shared local certificate. `ListParents` validates the child id as a UUID, maps database errors to `UNAVAILABLE`, and omits replies after client cancellation. An older Identity deployment without this method fails the lookup closed, so Expenses cannot show a stale parent list.

## Trace one call

1. The child signs in and calls Expenses with the normal member-session token.
2. Expenses checks the child is an active member of the requested circle and reads trusted currency/policy context from Groups.
3. Expenses calls Identity `ListParents({ childId })` using its own workload certificate.
4. Identity checks that certificate against the Guardian-only allowlist and reads guardian links from its own database.
5. Expenses validates the narrow reply shape and displays the names. The child still selects a parent, and the request endpoint rechecks that the link is active.

The RPC lookup is not a substitute for the per-request authorization check. A parent can withdraw a link after the screen loaded; request creation and each parent decision must call `CheckGuardian` again.

## Verification

The dedicated mTLS test verifies the intended Expenses workload can call `ListParents` and `CheckGuardian`, unrelated certificates are denied, and this permission does not grant `ListChildren`, Profile, SessionStatus or join-eligibility access. It also rejects malformed and newline-suffixed UUIDs before querying the provider. Both tests in `tests/parent-payment-guardian-rpc.test.ts` passed with real local mTLS certificates. See the [Expenses verification record](../../expenses/12-parent-payment-requests.md#local-verification-for-app-us-033) for the combined database, browser and build checks. Real deployment certificate provisioning and physical-phone acceptance remain separate.
