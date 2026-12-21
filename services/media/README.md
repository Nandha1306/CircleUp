# Media — MO-A02 policy and reservations

Read the short [study guide](STUDY.md) for the problem, request flow and file map.

See the [release integration lesson](../../learning/media/01-release-integration.md) for shared dependencies and readiness checks.

This is the local continuation of PR #2 on `feat/mk-03-media-reservations`.
The MK-03 reservation increment is retained; current task IDs are MO-A02 and
MO-A03. Media owns PostgreSQL policy and quota decisions. No Rules service or
GetEffectivePolicy RPC is used.

## Request and data flow

`POST /v1/groups/:groupId/photos` authenticates through an injected Identity
adapter, checks Groups membership, then reads Media's policy in the same
transaction that reserves quota. Region/organization come from the trusted
membership decision, never request headers. Inactive membership returns 404,
unavailable group features return 403, and failed adapters return 503. Peer calls
have a two-second application deadline; real adapters must also implement
transport deadlines/cancellation.

`access.ts` defines the adapter contract. The demo uses guarded Identity/Groups
fixtures. Real token/session verification, scoped admin MFA and mTLS membership
clients remain integration dependencies. Demo mode requires `CIRCLEUP_LOCAL=1`,
refuses production and binds loopback. The normal server without production
adapters stays not ready and never falls back to fixtures.

`GET /v1/admin/policies/media?scopeType=global` reads a policy. Use
`scopeType=region&scopeId=IN` or `scopeType=organization&scopeId=<UUID>` for
an override. PUT requires scoped admin authorization, all three values,
`expectedVersion`, a reason and a 16–512 character `Idempotency-Key`. Admin
authorization runs on every request, including retries; a real adapter must
check role, MFA and scope before returning.

A missing override has version `v0`. Existing rows use `v1`, `v2`, etc.
Stale edits return 409. Retrying the same actor/key and normalized request
returns the original response; changed payloads return 409. The transaction
writes policy, before/after audit, schema-valid `policy.changed` outbox event
and retry receipt together. Pending outbox delivery to Valkey is follow-up work;
persisting an event does not publish it.

Reservations resolve individual keys in organization > region > global order.
PUT replaces all values at its selected scope. Admin GET shows the selected row
over global fallback for a missing organization/region. It does not guess an
organization's region. Before using sparse organization overrides in the admin
UI, integrate a trusted organization-to-region resolver. Reservations already
receive both scopes from Groups and enforce both.

Shared transaction locks permit reservations across groups concurrently; an
exclusive policy-edit lock prevents committed edits racing stale reservation
decisions. Quota mutations and expiry lock each album row. Lowering quota keeps
usage intact and blocks allocations until they fit. Disabling Media blocks new
and retried reservations. Future approved-photo reads must retain membership
checks. MO-A03 must recheck policy during byte upload/completion.

## Files, migrations and configuration

- `migrations/001-reservations.sql`: albums and reservation metadata.
- `migrations/002-policies.sql`: policy, audit, outbox and retry receipts.
- `policies.ts`: validation, inheritance, versions and atomic edits.
- `reservations.ts`: locked quota accounting, grants and expiry.
- `access.ts`, `routes.ts`: provider boundaries and HTTP problem responses.
- `server.ts`, `database.ts`: lifecycle, bounded DB connections and cleanup.
- `swagger.ts`, `demo.ts`: local review UI and guarded fixture adapters.
- `Dockerfile`: bundles the server with a distinct runtime import alias and checks the emitted JavaScript syntax before creating the runtime image.
- `scripts/media.ts`: dedicated database check and versioned migration runner.

Use Node 24 and pnpm 10.28.2. Configure ignored `.env.local` from `.env.example`
with the `circleup_media` database and application user; never commit passwords.
Migrations refuse other databases. They are serialized and transactional, and
skip applied versions. Add a new migration instead of rewriting an applied one.

The global migration seed starts Media **disabled**, with baseline example
limits of 10,000,000 bytes/image and 100,000,000 bytes/group. An authorized edit
must confirm deployment limits and enable it. These are not claimed to be
sponsor-approved defaults. Starting the demo never resets stored policy.

```sh
pnpm install --frozen-lockfile
pnpm media:db:check
pnpm media:migrate
pnpm media:demo
```

Open <http://127.0.0.1:8106/docs>. Authorize `adminBearer` with the public
fixture `local-media-demo-admin`. GET the global policy, then PUT using its
returned version and a unique key such as `moa02-policy-demo-0001`:

```json
{
  "scope": { "type": "global" },
  "expectedVersion": "v1",
  "values": {
    "enabled": true,
    "imageMaxBytes": 10000000,
    "groupStorageMaxBytes": 20000000
  },
  "reason": "Confirm local demonstration limits"
}
```

Use the GET version rather than assuming `v1`. Authorize `bearerAuth` with
`local-media-demo-member`. Reserve against group
`00000000-0000-4000-8000-000000000003` with a unique reservation key:

```json
{ "contentType": "image/jpeg", "bytes": 10000000 }
```

Expect two grants within the configured 20 MB quota and 409 on the third.
Repeat the same key/body for the same grant; change the body with that key for
409. The upload URL intentionally has no handler yet: private keys are allocated,
not stored images. Grants expire after 15 minutes. Cleanup runs every 30 seconds
and during new reservations; failed allocations roll back quota.

`/healthz` is process liveness. `/readyz` requires configured adapters and the
reservation, policy, audit, outbox and receipt tables; missing migrations or DB
failures produce 503. If readiness fails, check the database and migrations.
Disabled-policy 403 needs an authorized edit, not a restart. A stale edit needs
a reload, and a changed request needs a fresh key. Never expose DB errors,
credentials or coordinates in logs or review screenshots.

## Verification and remaining acceptance

```sh
pnpm check
pnpm media:test:db
```

Ordinary tests do not connect to PostgreSQL. The explicit DB suite creates
isolated groups, actors and organization overrides and deletes only its rows;
it never truncates tables or overwrites global policy. It tests concurrent quota
and retry accounting, expiry/restart recovery, policy version conflicts,
disabled/size/quota enforcement, inheritance and rollback when outbox fails.

On 19 December, migration 2 and all 13 DB tests passed locally, including an
HTTP-to-PostgreSQL policy edit/reservation check. `pnpm check` passed lint,
backend and mobile types, contracts (60 paths / 22 event examples), 24 ordinary
tests and both web/admin builds. Full checks and all 13 PostgreSQL tests were
repeated successfully on Node 24.24.0. All six application Docker images built.
The Media runtime was then verified over mTLS: liveness 200, unconfigured
readiness 503 and unknown route 404, in an isolated container with no public
ports. A duplicate createRequire declaration found in that probe was corrected
with a distinct banner alias; Docker now runs `node --check` on the emitted
bundle so the same syntax error fails image construction.

The identical shared gateway/contracts also passed 41 REST routes, upload
forwarding, header isolation, edge TLS, backend mTLS rejection and WebSockets.
A frozen-lockfile install restored missing mobile dependencies without changing
the lockfile. These are author-run results; hosted CI and independent review of
the new changes remain pending. The 17 December demo remains earlier evidence.

Real Identity/Groups adapters, scoped admin/MFA proof, Valkey delivery,
independent review and deployed integration remain pending. MO-A03 adds upload,
completion and submission jobs, MO-A04 image processing, and MO-A05 album and
download screens. This increment does not establish full Stage A completion.
