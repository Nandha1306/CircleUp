# MO-A02 — what I built and how it works

## The problem

Two people can upload at the same time. Checking free space separately could
let both reserve the last available bytes. Also, the old demo got image limits
from a fixture instead of Media's own database.

## What changed

Media now stores its policy and exposes admin GET/PUT endpoints. Each reservation
checks membership, loads the stored policy, locks the group's album row and
reserves bytes in one PostgreSQL transaction.

Example: with a 20 MB cap, twelve simultaneous 10 MB requests admit exactly two.
The check is `used bytes + reserved bytes + new bytes <= cap`.

## Follow one request

1. `routes.ts` validates credentials, the group ID and the request body.
2. `access.ts` gets a trusted membership decision with region/organization.
3. `reservations.ts` starts a transaction and reads Media's effective policy.
4. It checks enabled/size limits and locks the album before changing quota.
5. It records the reservation and returns the same grant for an identical retry.
6. A failure rolls back the transaction; expiry later releases reserved bytes.

Policy edits use `expectedVersion` to stop one admin overwriting another's edit.
A retry key prevents duplicate edits. Policy, audit, event and retry receipt
commit together, so a failed event insert cannot leave a half-finished edit.
An outbox is a durable queue table; inserting a row does not yet send it to Valkey.

## Files to study

| File | What to look for |
| --- | --- |
| `migrations/002-policies.sql` | Policy, audit, outbox and receipt tables; default disabled policy |
| `src/policies.ts` | Scope/body validation, inheritance, versions and retry-safe edits |
| `src/transaction.ts` | BEGIN/COMMIT/ROLLBACK and locks shared by policy/reservations |
| `src/reservations.ts` | Album row lock, quota accounting, identical retries and expiry |
| `src/access.ts` | Identity/Groups adapter boundaries, deadlines and denial handling |
| `src/routes.ts` | GET/PUT policy and POST reservation handlers |
| `src/demo.ts`, `src/server.ts` | Guarded local fixtures and server lifecycle |
| `src/swagger.ts` | Current local API documentation |
| `Dockerfile` | Distinct runtime import alias and a syntax check of the actual bundle |
| `../../scripts/media.ts` | Append-only migration runner |
| `../../tests/media-db.test.ts` | Actual PostgreSQL concurrency and rollback proof |
| `../../tests/media.test.ts` | Invalid input, authorization and dependency failures |

## What I verified

On 19 December: `pnpm check` passed and the separate PostgreSQL suite passed
13 tests. This includes HTTP-to-database policy enforcement and twelve concurrent
reservations. Full checks and the 13 DB tests were also repeated on Node 24.24.0.
All six images built; Media's actual container passed mTLS probes: health 200,
unconfigured readiness 503, unknown route 404. Shared gateway transport passed.

The runtime probe caught a duplicate createRequire declaration from the Docker
banner and Swagger import. A unique banner alias fixes it. Docker's new
`node --check` step validates the emitted bundle so this failure cannot hide
behind a successful TypeScript check/image build again.

Local merge: `5b0afbe`. Implementation: `5cf2f70`. These commits are unpushed.
See [the run guide](README.md) for commands, demo tokens and configuration.

## What is still pending

Real Identity/session checks, Groups mTLS membership, scoped admin/MFA proof,
Valkey outbox delivery, hosted CI and independent review. Image bytes,
worker processing and downloads are separate upcoming work. Never present the
fixture demo as full integrated acceptance.
