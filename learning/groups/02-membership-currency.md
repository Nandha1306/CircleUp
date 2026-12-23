# 02 · Stored currency in the membership RPC

Previous: [Create a roster group](01-roster-groups.md) · [Index](README.md)
Next: [Groups service learning index](../services/groups/README.md)

## Before and after

Before, Groups stored a currency but its private membership response did not
include it. Expenses PR #45 already expects that response to contain `currency`.
After this change, the RPC returns the currency saved on the requested group.
This is a provider change; Expenses is not added or changed on this branch.

## The contract: a new field, not a new currency rule

An RPC (remote procedure call) lets one service ask another service for a result.
The [protobuf contract](../../docs%20v2/internal.proto) describes the bytes they
exchange. The existing `Membership` message now ends with:

```proto
  string region = 5;
  optional string organization_id = 6;
  string currency = 7;
```

`string` means text. `currency` is the field name. `7` is its numeric identity
inside the encoded message, not a currency value or default. Numbers 1–6 retain
their existing names and meanings. Never reuse a field number for different data:
old applications use these numbers to understand a message.

## From the database to the response

In [membership.ts](../../services/groups/src/membership.ts), the query starts:

```ts
`SELECT g.membership_revision AS revision,g.region,g.currency,g.organization_id AS "organizationId",
```

`g` is the SQL alias for the group being checked. `g.currency` reads its stored
value; `AS` renames the other selected columns for the JavaScript result. The
query still uses `$1` for the group ID and `$2` for the user ID, with values sent
separately from SQL text. Currency is not taken from the request, inferred from
the region, or replaced with a constant.

The existing response code forwards the selected row:

```ts
done(null, {
  ...row,
  active: !!row.role,
  groupFeaturesAvailable: !!row.role && row.enough,
});
```

`...row` copies the row's named properties, now including `currency`. `!!` converts
a value to `true` or `false`; role zero means the user is not allowed to act as
a member. The serializer then encodes fields declared in the protobuf contract.
Both changes are needed: selecting a value without declaring the protobuf field
would cause the serializer to leave it out.

For a group saved with `currency = 'EUR'`, a membership call returns `EUR`, even
when its region is `IN`. A later stored value of `USD` is returned on the next
call. That database update is a regression-test fixture, not a new supported
currency-editing feature. Membership, disabled-group decisions, unknown-group
errors and mutual TLS (both services proving identity with certificates) retain
their existing behavior. Receiving currency alone never grants membership.

## Compatibility and rollout

Old protobuf clients ignore unknown field 7 and keep reading fields 1–6. Media,
Location and Realtime use the existing fields and need no application changes.
Media also uses snake_case loader names; adding `currency`, which has no
underscore, does not change those names.

A new client talking to an old Groups server receives missing currency (or the
proto3 empty-string default when its loader requests defaults). There is no
fallback currency. Expenses PR #45 validates currency and refuses missing or
invalid values; it must not guess. Deploy the updated shared contract and Groups
provider before relying on currency in Expenses, and rebuild consumers using the
updated contract. No database migration is required: `groups.currency` already
exists. Existing stored groups are not rewritten.

The organization and authorization rules are unchanged. This private response is
not a new public HTTP endpoint and does not expose another service's database.

## Verification and extension

Use Node 24 and `pnpm install --frozen-lockfile`, then run:

```text
pnpm exec vitest run tests/membership-contract.test.ts services/groups/src/integration.test.ts
pnpm check
```

Set `GROUPS_TEST_URL` to a disposable PostgreSQL database for the integration
test; otherwise it skips. That test creates and drops a random schema, starts a
real loopback RPC listener, and uses synthetic local users. It checks stored
currencies, membership flags, disabled groups and unknown groups. These are local
fixtures, not deployed Expenses acceptance.

The wire test uses an explicit copy of the pre-change message to check both
directions: old clients can decode new responses, and new clients can decode old
responses without inventing currency. A failing currency assertion can mean the
provider or its protobuf contract is stale; update both before debugging callers.

Verified locally on 23 December 2026 with Node 24.13.0 and pnpm 10.28.2:

- Frozen-lockfile installation passed without a lockfile change.
- The wire test and real PostgreSQL/RPC regression passed. The database test
  also retains its existing concurrent-join and normal-group flow checks.
- The actual Expenses membership client from PR #45 at `f57cfe9` received stored
  `GBP` from the updated Groups listener. The existing Realtime client preserved
  its membership decision against that listener. This used scratch copies of
  client source, synthetic users and loopback fixture transport; it does not
  certify the complete Expenses HTTP or deployment flow.
- `pnpm check` passed lint, server/mobile TypeScript checks, contract validation,
  tests and server/web/admin builds: 332 tests passed, 112 optional integration
  tests skipped. Groups database tests and existing mutual-TLS tests ran.
- Final diff review confirmed that production changes only add field 7 and select
  the stored column. Existing field numbers, parameterized query inputs,
  authorization flags, TLS and error handling are preserved. The current service
  images already copy the protobuf contract; no generated bindings are required.

Peer review, CI for this branch and full Expenses acceptance are separate
checkpoints. Publishing this change does not certify deployment or acceptance;
deploy updated Groups before Expenses relies on the currency field.

Exercise: explain why a field numbered 7 is compatible but changing the meaning
of field 5 would break older clients. When adding another field, choose an unused
number and repeat the two-direction compatibility test.
