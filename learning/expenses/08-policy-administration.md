# Expense policy administration

[README](README.md) · [Previous](07-event-publisher.md)

## What changed

Administrators with the Expenses permission can load and change the enabled
setting for a global, region or organization scope. The editor lives in
[Editor.tsx](../../apps/admin/features/policies/Editor.tsx). It loads a scope,
shows its version and requires a reason before saving. The service checks the
current admin session and scope on every request, including conditional reads
and retries.

| Before | Now |
| --- | --- |
| A single database flag controlled all expenses. | The existing flag remains the global setting, with optional regional and organization overrides. |
| Changing the flag required direct database access. | Authorized admins can edit it through the API and editor. Each edit records an audit entry and an outbox event. |
| Audit entries could be read only in the database. | The editor lists them and can restore an earlier version as a new one. |

The member endpoints resolve the setting from trusted Groups membership data.
An organization override wins over a region override, which wins over global.
The member request requires a valid region and validates the organization ID
when present. A caller cannot select a policy by supplying a region header.

## Reading a scope

[policies.ts](../../services/expenses/src/policies.ts) defines a TypeScript
union called `Scope`. The `type` field tells TypeScript which shape is in use.

```ts
export type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };
```

Global has no ID. A region uses two uppercase letters, and an organization uses
a UUID. The parser rejects extra fields and converts organization UUIDs to
lowercase so equivalent requests use the same stored key.

The admin GET accepts `scopeType` and, when needed, `scopeId`. For example,
`/v1/admin/policies/expenses?scopeType=region&scopeId=US` can return

```json
{"scope":{"type":"region","id":"US"},"version":"v42","values":{"enabled":false}}
```

A scope without an override inherits the global value. The admin organization
endpoint has no organization-to-region mapping, so its read uses the global
value when no organization override exists. A member request with a trusted
region can instead inherit that region's override. Administrators should review
this distinction before editing an organization.

The resolver applies matching rows in priority order.

```ts
let enabled = global.enabled;
let revision = global.revision;
for (const row of rows) {
  enabled = row.enabled;
  revision = Math.max(revision, row.revision);
}
return { enabled, version: 'v' + revision };
```

The loop starts with global and applies region before organization. The version
uses the greatest matching revision, so changes to inherited settings also
invalidate an older view. Versions can skip numbers.

## Editing and conditional requests

[policy-routes.ts](../../services/expenses/src/policy-routes.ts) checks the
administrator's permission before returning a cached representation. A
successful GET has an ETag such as `"v42"` and private, revalidated caching.
The editor can send that value in `If-None-Match`. A 304 means the authorized
representation is unchanged. The editor then uses its previously loaded value.

A PUT includes the scope, expected version, new value and a reason. It also
requires an idempotency key. The editor sends the version in `If-Match` as
well. A stale version returns 409 without a precondition, or 412 when a matching
precondition was supplied and the stored version has since changed. A malformed
or inconsistent `If-Match` is rejected. Reload and review before saving again.

```json
{
  "scope": {"type": "region", "id": "US"},
  "expectedVersion": "v42",
  "values": {"enabled": true},
  "reason": "Synthetic policy review"
}
```

The update transaction first locks the global row and checks the receipt.

```ts
const { rows: [receipt] } = await client.query<{ request_hash: string; response: View }>(
  'SELECT request_hash,response FROM expense_policy_receipts WHERE actor_id=$1 AND idempotency_key=$2',
  [actorId, key],
);
if (receipt) {
  if (receipt.request_hash !== hash) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
  await client.query('COMMIT');
  return receipt.response;
}
```

The bracket pattern extracts the first row from the query result. The receipt
belongs to the verified actor and key. An identical normalized request receives
the original response even if a later edit changed the policy. Reusing the key
for different input returns a conflict. The editor creates a new key for each
save attempt, so after a network failure it should reload to establish the
current state.

The transaction compares the current version, allocates a revision and writes
the global row or scoped override. It then writes the private audit record,
receipt and `policy.changed` outbox event before committing. A failure rolls
back all those writes. Sequence values may be skipped after a rollback. The
event carries the policy ID, revision and scope. The reason and actor remain
in the private audit table.

## History and restore

`GET /v1/admin/policies/expenses/history` takes the same `scopeType` and
`scopeId` as the policy read. It returns the newest change first, at most 100,
from the `expense_policy_audit` table that migration 004 already created. No new
migration was needed. When older entries exist the answer has `nextCursor`; send
it back as `before`.

```sql
WHERE after_values->'scope'=$1::jsonb AND ($2::integer IS NULL OR revision<$2)
ORDER BY revision DESC LIMIT $3
```

`after_values` is a JSON column. `->'scope'` takes the scope out of it, so a
region sees only its own entries. `$2` is the cursor; without one it is `NULL`
and the first half of the `OR` lets every row through.

`POST /v1/admin/policies/expenses/rollback` names an old version instead of a
value:

```json
{
  "scope": {"type": "region", "id": "US"},
  "version": "v43",
  "expectedVersion": "v44",
  "reason": "Undo a mistake"
}
```

Save and restore share one function, `savePolicy`. Only one step differs:

```ts
const values =
  'version' in input ? await valuesAt(client, input.scope, input.version) : input.values;
```

`'version' in input` asks whether the object has a `version` field. TypeScript
uses the answer to know whether this is a restore or a save. `valuesAt` finds
the old entry (404 if this scope has none) and checks its value against today's
rules (400 if it is no longer allowed). It runs after the receipt and version
checks, so a repeated request still gets its first answer.

In the example the result is `v45` with the value of v43, plus its own audit
entry and `policy.changed` event. v43 and v44 stay in the list unchanged.

The first value from the migration, and changes typed directly into the
database, have no audit entry. They are not listed and cannot be restored by
version. The first listed entry still shows the value before it.

## Locks and deployment

[004_policies.sql](../../services/expenses/migrations/004_policies.sql) adds
the override, audit and receipt tables. It preserves the existing global value
and revision and starts the sequence at that revision. Run the service
migrations before serving requests. The global row is also the lock shared by
member transactions and admin edits. Member transactions take a shared lock
while checking policy. An edit waits for those transactions to finish and
holds an exclusive lock until its writes commit.

A scope override currently cannot
be removed through the editor. Setting it to the inherited value still leaves
an explicit override in place.

## Verification

The focused [PostgreSQL tests](../../tests/expense-policies-db.test.ts) use an
isolated schema. They cover migration adoption, inheritance, normalized retries,
conflicts, concurrent updates, transaction rollback, lock waiting, history pages
and restore. The [HTTP tests](../../tests/expense-policy-http.test.ts) check that
a regional admin cannot read or restore another scope. With a
disposable database configured in `EXPENSES_TEST_URL`, run
`pnpm exec vitest run tests/expense-policies-db.test.ts`. Without a database
URL the PostgreSQL cases are skipped.

Try tracing an organization with a regional override through a member request
and an admin read. Explain why the two values can differ until an organization
override is saved.

Exercise: restore v43 twice with the same key, then with a new key and the same
`expectedVersion`. Predict each answer before running it.

## Rollout and access

The shared admin verifier rejects a grants array containing an unknown domain.
Deploy the updated verifier to Identity and every service that accepts admin
tokens before provisioning the Expenses grant. Production access requires an
explicit authorized grant. The local demo provisions Expenses only for its
synthetic admin.

For rollback, remove the Expenses grant and obtain a fresh elevated session
before reverting to older verifiers. Existing elevated tokens can remain valid
for up to 300 seconds unless the session is revoked. Ensure old tokens have
expired or been revoked before deploying the older verifier.

An older Expenses API understands only the global flag. Before rolling back to
that API, set the global flag to disabled while the new API is still available.
Keep it disabled until scoped enforcement is restored. Otherwise an older API
with global enabled would ignore regional or organization disables. Keep the
additive migration and audit data; removing it is not required for this rollback.

The separate publisher change is tracked in [PR #57](https://github.com/Nandha1306/CircleUp/pull/57)
and lesson 07. An outbox row alone
does not deliver an event. Deploy the publisher to deliver these events to
the stream. Verify delivery in the target environment after deployment.

## Verified results and limits

History and restore were verified locally on 27 December 2026 with the storage,
HTTP and Chrome tests in the two files above. The gateway was not run.

The first version was verified locally on 24 December 2026 in `feat/expense-policy-admin`, based on
release `1c9ad6f`:

- `pnpm check` passed: lint, root/mobile types, contracts, 436 tests and
  server/web/admin builds. Another 142 opt-in integration tests were skipped;
  these are not acceptance evidence. All policy database and HTTP/browser
  cases were enabled. The existing LiveKit chunk-size warning remains
  non-blocking.
- Seven policy validation/storage tests and seven grant/HTTP/browser tests
  passed. Coverage includes scopes, permissions, stale edits, retries, concurrent
  updates, audit/outbox/receipt rollback, and policy lock ordering. Browser
  coverage used `EXPENSE_POLICY_BROWSER_TEST=1` with headless Chrome.
- The browser exercised the actual Expenses editor and HTTP handlers with real
  PostgreSQL storage. Admin credentials were signed synthetic tokens; the
  session-status mTLS RPC was real with fixture decisions. This does not claim
  that the real MFA login journey was exercised. The browser verified loading,
  disabling/re-enabling expenses and clearing a draft after session revocation.
- Five real Groups RPC integration cases passed, including a new check that
  the stored group region determines whether member operations are enabled.
- `circleup-expenses:policy-admin` built successfully. Its packaged
  `node migrate.mjs` applied all four migrations in a disposable isolated schema
  and initialized the policy ID and defaults. The schema was removed afterward.

No production admin grants were changed. Hosted CI, peer review, merge and
staging/gateway acceptance remain separate checkpoints. The complete local app
was not launched; its synthetic admin provisioning was updated in source.
Publishing was authorized by Mohan; peer review and deployed acceptance are
recorded separately from these local results.

Before publication, release `09b5cfe` was integrated, including the merged
publisher and signed call-webhook work. Final `pnpm check` passed with 443 tests
passed and 144 skipped; lint, root/mobile types, contracts and all application
builds were green. The seven publisher integration cases were enabled alongside
the policy, browser and real Groups RPC cases. A new case delivers a committed
`policy.changed` event through the actual Valkey broker, checks that a retry does
not create another event, and excludes the private audit actor and reason from
the event body. The ten PR metadata validation cases also passed.
