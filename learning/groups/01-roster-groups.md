# 01 · Create a group from an email roster

Previous: [Groups runtime](../../services/groups/README.md)
Next: [Stored currency in the membership RPC](02-membership-currency.md)

## Before and after

Before, the owner created a group and submitted invitations individually.
Now the owner pastes email addresses, previews normalized recipients and confirms
one request. Groups creates the group and invitations in one transaction.
The capacity check previously read the old `group_policy` table, so it missed
admin edits. It now reads `group_effective_policy` using the new group's scope.

## Input and preview

The shared UI accepts addresses separated by commas, spaces, semicolons or new
lines. It does not import CSV names, student identifiers or guardian links.

    const emails = value.trim().split(/[\s,;]+/).filter(Boolean).map(email => email.toLowerCase());

split separates entries, filter removes empty entries and map normalizes case
to match existing recipient handling. Duplicates are rejected after normalization.
Editing input clears the preview. The 100-entry and 30,000-character limits bound
processing; the group's current capacity may impose a smaller limit.

## One transaction

A borrowed connection holds writes until COMMIT. The shared transaction lock uses
the same lock key as scoped policy edits, so an edit cannot change the effective
policy midway through creation. This is a snapshot for this transaction; later
policy changes do not resize groups that already exist.

```ts
await client.query('BEGIN');
await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");
const { rows: [group] } = await client.query(
  `INSERT INTO groups(name,currency,region) VALUES($1,'INR','IN')
   RETURNING id,name,currency,region,organization_id`,
  [name.trim()],
);
const { rows: [policy] } = await client.query(
  `SELECT (settings->>'groupMin')::int AS min_size,
          (settings->>'groupMax')::int AS max_size
   FROM group_effective_policy($1,$2)`,
  [group.region, group.organization_id],
);
if (emails.length + 1 > policy.max_size) invalid('The roster and owner exceed the current maximum group size.');
```

`$1` and `$2` are values passed separately from SQL text. The group is inserted
first so the lookup uses its actual region and organization. This HTTP request
does not accept either scope from the caller: the new group is in `IN` with a
null organization, and `group_effective_policy` chooses the matching regional
policy or falls back to global settings. The owner counts towards `groupMax`.
For example, `groupMax: 2` permits one roster recipient plus the owner.

`const { rows: [group] }` extracts the first database result: it means the same
as `const result = await client.query(...); const group = result.rows[0];`.
In SQL, `settings->>'groupMax'` reads a JSON value as text; `::int` converts it
to a number, and `AS max_size` names that result field for TypeScript.
The advisory lock is a PostgreSQL coordination rule used by this service:
creations share the lock, while admin edits take exclusive access until commit.

After the limit passes, the repository inserts the owner, invitations and event
on the same connection, then commits. A failure rolls back all four kinds of
records. The returned status uses the same effective `groupMin`: with a minimum
of two, the owner-only new group is `forming`; with a minimum of one, it is
`active`.

```ts
await client.query(
  "INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner')",
  [group.id, owner.id],
);
```

SQL placeholders keep values separate from SQL syntax. Only the owner is enrolled.
Recipients must accept email-bound invitations and meet existing eligibility.
Tokens are random, only hashes are stored, and the response contains manual links.
The group event uses the existing helper on the same connection. Failure rolls
back the group, membership, invitations and event together.

## Source map

- packages/groups-ui/roster.ts validates input on client and server.
- packages/groups-ui/RosterForm.tsx renders preview and confirmation.
- services/groups/src/repositories/roster.repository.ts writes transactionally.
- services/groups/src/routes.ts validates HTTP input and uses the caller identity.
- docs v2/openapi.json documents the endpoint.

No migration is needed. Existing tables are reused. The response uses
Cache-Control: no-store because invitation links are sensitive.

## Limitations and remaining acceptance

Now: a roster created by a teacher becomes a school class tracked on the **Classes** screen; see [07 · Teacher classes and school roster](07-teacher-classes.md). The roster still is not a guardian authorization.

This is the roster invitation foundation for APP-US-019. Student/guardian identity and consent criteria remain separate.
No recipients gain membership or location access merely by appearing in a roster.
Real notification delivery and physical-device acceptance remain separate work.

The endpoint does not replay responses for idempotency keys. If a response is
lost, inspect the group list before retrying. Links remain only in current UI
state, as with existing manual invitations. Changing account or unmounting the
screen clears them. Persistent delivery requires the Notifications handoff.

## Verify and change

    pnpm exec vitest run tests/group-roster.test.ts tests/group-roster-db.test.ts

Set GROUPS_TEST_URL to a disposable PostgreSQL database to enable the database
case. It creates and later drops a random schema. It checks owner-only enrollment,
global, regional and organization policy capacity (including exact-limit acceptance), duplicates,
event insertion and rollback after a late failure. `groupMax` is read at creation;
the saved group does not retain a policy revision, and membership added later is
validated by the join flow against that flow's effective policy.
Parser tests cover normalization, invalid addresses and processing limits.
The organization test temporarily sets a database default inside its disposable
schema. This is a fixture to check policy precedence, not a supported organization
selection flow. Add trusted scope assignment only when that flow and its contract
are agreed; the current request still accepts only a title and roster.

Verification on 23 December 2026: the new capacity regression failed against the
`origin/release` implementation because the oversized request was accepted. With
the fix, all 10 focused tests passed, including the existing simultaneous final-seat
join test in `services/groups/src/integration.test.ts`. Chrome also exercised the
shared Groups UI against real local HTTP and PostgreSQL: owner plus two recipients
was refused at maximum two with no saved group; owner plus one succeeded.
Browser authentication used synthetic local accounts. Full APISIX acceptance is
pending: Docker could not resolve its image registry to download the gateway image.
The final Node 24 `pnpm check` passed lint, both TypeScript checks, contract
validation, tests and both web builds: 331 tests passed and 112 were skipped.
The Groups database tests ran; unrelated integration suites requiring additional
database, event or gateway configuration were skipped. CI and peer review remain
pending. No schema migration or changes to existing saved data are required.

Change labels in RosterForm.tsx. Change limits in roster.ts and HTTP/OpenAPI schemas
together. Exercise: explain why a roster does not grant membership or GPS access.

The roster-name input is labelled Roster title so existing Group name browser selectors remain unambiguous.
