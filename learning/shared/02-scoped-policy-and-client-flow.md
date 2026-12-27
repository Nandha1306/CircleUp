# 02 · Scoped owner policies and conditional snapshots

[Reading path](README.md) · [Previous: Durable events](01-durable-events.md) ·
[Next: Live policy recovery](../services/realtime/12-policy-invalidation.md)

This lesson completes the cross-domain policy flow after Identity's
[first policy increment](../services/identity/13-scoped-policy.md).

| Before | Current flow |
| --- | --- |
| Groups used one global policy | Stored group region/organization selects its own effective policy |
| Other owners lacked public history/restore | All four owners provide scoped history and rollback |
| Only Identity editor revalidated reads | Every domain editor sends validators and shows audit history |
| Snapshot reads always transferred JSON | Authorized Groups, Location and Media JSON reads support ETag/304 |
| Policy events could be acknowledged without refreshing a screen | Scoped event metadata reaches the existing snapshot recovery path |

## Owner storage and trusted context

An override is a rule for a narrower scope. Organization takes precedence over
region, which takes precedence over global. Admin writes supply a complete
validated set of values. Media's stored nullable keys also support per-key
inheritance for existing data. A client cannot invent its group organization
by adding a request header: Groups returns stored context over private mTLS.

In [Groups migration 005](../../services/groups/migrations/005_scoped_policy.sql):

```sql
WHERE p.scope IN ('global','region:'||region,'organization:'||lower(organization))
ORDER BY CASE p.scope WHEN 'global' THEN 0 WHEN 'region:'||region THEN 1 ELSE 2 END DESC LIMIT 1
```

`||` joins strings in SQL. For region `IN` and organization `abc`, the lookup
checks `global`, `region:IN` and `organization:abc`. `CASE` gives the rows a
priority; descending order puts the narrowest available rule first. `LIMIT 1`
selects that row. Actual organization IDs must be valid UUIDs.

Groups uses the result for joining ages/capacity, group status and membership
feature availability. Joins hold a shared policy lock until their transaction
ends. An edit takes the matching exclusive lock, so a concurrent edit cannot
slip between eligibility validation and admission. Location and Media retain
their existing policy locks and trusted Groups membership context.

## Editing, auditing and restoring

Each owner implements GET/PUT `/v1/admin/policies/{domain}` and scoped
`/history` GET plus `/rollback` POST. Domain means `identity`, `groups`,
`location`, `media`, `expenses`, `events` or `calls`. The last three gained history
and restore on 27 December 2026. Their entries start with the first admin change;
no baseline was added for older values. Authentication and scope authorization happen before
returning policy data, history, a cached response or a write receipt.

The write order is: validate input and authority; begin the transaction and
lock; check the idempotency receipt; compare the loaded version; save policy,
audit, receipt and outbox; commit. Failure rolls back all those writes.
An idempotency receipt is a saved response for an actor/request key. Reusing
the same key and matching input returns that response. Different input
with the same key is a conflict. A rollback uses the same guarded write path
and creates a new revision rather than decrementing the current one.

Groups, Location and Media migrations introduce owner revision sequences.
A sequence allocates increasing numbers. This prevents a newly created
override from accidentally reusing its inherited representation's version.
Inherited views also change their validator when a dependency changes.
Sequence gaps after a rolled-back transaction are harmless: revisions are
identifiers, not a count of successful edits.

History returns at most 100 entries and `nextCursor` when another page exists.
Use that cursor as the next `before` query parameter. Entries contain actor,
reason, previous/new values and time. Migrated legacy snapshots explicitly
label unavailable previous values; they do not prove an older before-state.

## HTTP validators and client cache

An ETag is an opaque label for a representation. A client sends its saved
label as `If-None-Match`; 304 means reuse the saved body. This saves transfer,
not authorization or necessarily a database read. An owner still checks access.

In [the snapshot hook](../../packages/server/policy-http.ts):

```ts
const tag = `"${createHash('sha256').update(payload).digest('hex')}"`;
reply.header('ETag', tag).header('Cache-Control', 'private, no-cache');
```

The backticks create a template string; `${...}` inserts an expression.
Here the hash labels the serialized JSON, not a security credential. The hook
only runs for successful JSON GETs under `/v1/groups`, after owner handlers.
Image bytes, denied requests and policy APIs use their own response behavior.
`Vary: Authorization, Cookie` distinguishes authenticated representations.

In [the shared cache](../../packages/realtime-client/snapshots.ts):

```ts
if (credential !== this.credential) {
  this.clear();
  this.credential = credential;
}
```

`!==` means not equal. A changed credential clears the in-memory cache and
advances an epoch, a counter identifying the current request lifetime. A late
response from an earlier epoch cannot restore old account data. The cache
holds at most 64 URL/query representations; it never writes browser storage.
Groups and the shared web/native Media client use this cache.

Admin PUT sends the loaded version in both `expectedVersion` and quoted
`If-Match`. A stale HTTP precondition returns 412. A body-only stale version
returns 409. Both require reload/review. This change applies write conditions
to the existing versioned policy contracts; it does not invent version fields
for unrelated actions that already use transaction locks and idempotency.

## Migrations and extension

Apply Identity 005 (from the prior increment), Groups 005, Location 004 and
Media 006 before starting the changed services. Run the established owner
migration commands against isolated local databases first. Retained legacy
tables support migration evidence; old application binaries that still read
those tables are not a safe rollback after new scoped writes. Prefer a forward
fix or an explicitly planned database/application restore together.

No central policy service or cross-service database access is introduced.
To add a policy key, update its owner validation, effective resolver, history
schema/contracts and actual feature enforcement together. Publish metadata
through that owner's outbox; never put private policy values in socket events.

Exercise: trace two editors saving the same inherited region version.
Interview question: why must authorization run before returning 304?

[Previous](01-durable-events.md) · [Next: Live policy recovery](../services/realtime/12-policy-invalidation.md)
