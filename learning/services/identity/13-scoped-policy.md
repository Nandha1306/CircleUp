# Scoped policy and history

Previous [Outbox code](12-outbox-code-and-logic.md) · [Reading path](README.md) · Next [Teens and parents](14-teens-and-parents.md)

| Task | Before | Implemented flow |
| --- | --- | --- |
| CU-026 | Global registration row only | Scoped admin reads/updates and authorized resolution |
| CU-027 | No Identity policy history | Paginated actor/reason/before/after audit and version restore |
| CU-028 | Policy editor had no conditional cache or restore | Scoped cache, version guards and history/restore controls |
| CU-137 | No Identity policy HTTP validators | ETag, authenticated 304 and stale If-Match 412 |
| CU-024 / CU-036 | Missing policy operations | OpenAPI-generated APISIX routes and live acceptance |

Previously registration read only the global row. Now it reads the applicable
region while holding a shared database lock. Admin edits take the matching
exclusive lock, so registration cannot see half of a change.

In [registration](../../../services/identity/src/registration/service.ts)

```ts
const policy = await transaction.readPolicy(validProfile.region);
const age = checkRegistrationAge(validProfile.dateOfBirth, now.toISOString().slice(0, 10), {
  registrationAgeMin: policy.ageMin, registrationAgeMax: policy.ageMax,
});
```

The dot reads a property from an object. Await pauses this function until the
database returns. For region IN, an IN policy takes precedence over global.
The age function compares completed birthdays to the two inclusive limits.
Organization resolution is available for authorized admin requests with both
context IDs. Registration has no organization context.

In [policies](../../../services/identity/src/policies.ts)

```ts
if (before.version !== input.expectedVersion) throw new IdentityError(conditional ? 412 : 409, 'VERSION_CONFLICT', 'Reload policy');
```

The !== operator checks whether values differ. The question mark chooses 412
when an HTTP condition was supplied. A stale edit cannot overwrite a newer
version. The transaction saves the new values, audit record, receipt and event
together. Restoring an older version creates a new version.

The resolver orders matching rows before choosing the last one.

```ts
const row = result.rows.at(-1);
if (!row) throw new Error('Identity policy missing');
return { ageMin: row.age_min, ageMax: row.age_max, version: row.version };
```

The negative index means the last array item. SQL orders global first, region
second and organization last. Each edit supplies both age keys, so choosing
the final row selects both values. There is no support for a partial override.
For global 18–90, region 21–80 and organization 25–75, resolving the matching
organization returns 25–75. Without that organization it returns 21–80.
The admin resolution endpoint requires grants for both supplied scopes.

## Saving and retrying

```ts
const hash = createHash('sha256').update(JSON.stringify([input, rollbackVersion ?? null])).digest('hex');
```

The hash identifies the normalized request. The receipt stores this hash with
the actor and idempotency key. Repeating the same request returns its previous
result even if a later edit has happened. Reusing the key with different input
returns 409. A new request checks the current version inside the database lock
before saving. A missing scope inherits the selected policy version, so a
change to that inherited policy invalidates the loaded version.

```ts
await client.query('COMMIT');
return result;
```

Commit makes the policy, history, receipt and outbox visible together. If a
query fails, the catch block runs ROLLBACK and the finally block releases the
connection. The publisher later reads the outbox. It holds a row lock while
publishing one event, so a slow broker can delay that worker. A crash after
publication can redeliver the same event ID.

The current worker handles a small policy-edit volume. If broker latency or
pending-event volume causes sustained delays, extend this separate policy
outbox with the existing revocation worker's leased claims and retry backoff.
That extension is planned; it is not implemented by this change. The separate
scoped policy feed now indexes Identity event metadata and refreshes relevant
authorized group snapshots. The revocation consumer still owns session
revocations. Continue to [cross-domain policy flow](../../shared/02-scoped-policy-and-client-flow.md)
and [live policy recovery](../realtime/12-policy-invalidation.md) for that extension.

Rollback reads a saved version and passes its values through the same update
checks. For example, restoring v2 while v4 is current creates v5. The
history endpoint returns up to 100 entries and a cursor when more exist.
The migrated global baseline is recorded in history so it can be restored.

In [the editor](../../../apps/admin/features/policies/Editor.tsx), the cached
response is tied to its request path. A matching ETag lets a GET return 304,
meaning the stored response is still current. PUT sends the quoted version
and an idempotency key so a retry can identify the same edit.

## Practice

Load an authorized region, change its age limits with a reason, and load its
history. Restore an earlier version and inspect the new version. A scoped
grant is required for each requested context. Global defaults migrated from
the previous table remain development defaults.

Run `pnpm exec vitest run tests/identity-policies-db.test.ts` with
`IDENTITY_DB_TEST=1` and a dedicated `IDENTITY_DATABASE_URL`. Without the
flag the database test is skipped. Apply migration 005 before starting the
updated service. The old registration policy table is retained for migration
compatibility and is no longer read by registration.

The dedicated PostgreSQL policy test and local APISIX acceptance test passed
during implementation. The gateway test exercises conditional reads, stale
writes, history, rollback, resolution and session revocation. The browser
conditional request test passed with a mocked fetch response.

Exercise: What happens when two editors save the same version?

## Verification

Lint, root/mobile type checks, 65 OpenAPI paths, 22 event examples and the
server/web/admin builds passed. Dedicated PostgreSQL runs passed the two
policy tests, 13 registration tests and 10 session tests. The live APISIX
acceptance and browser conditional-request test passed. These are local
fixtures and integration results, not production deployment or owner sign-off.

The final full-suite command was
`pnpm test --maxWorkers=2 --testTimeout=15000`: 313 passed and 112 opt-in
tests skipped. The dedicated PostgreSQL and APISIX runs above separately
executed the relevant opt-in coverage. Earlier sandbox runs hit blocked
filesystem hardlinks and machine-load timeouts; the final run used local
access, two workers and a 15-second per-test limit without changing test logic.
