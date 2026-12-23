# Media study notes — MO-A03 and MO-A02

## MO-A03 provider/gateway follow-up — 20 December

Upload/completion now has an S3-compatible adapter, the documented mTLS
membership client, and actual TLS Valkey delivery. Connected mode verifies
Identity sessions and scoped Media admin grants and uses the private Groups
peer. It never substitutes test credentials. The 23 December S3 handoff is
recorded in the [staging guide](../../learning/media/03-s3-staging-iam.md);
deployed verification remains pending.

Follow the new part: Groups returns a membership decision over a bounded mTLS
RPC; Media reserves/uploads/completes using its existing policy and quota locks.
The completion transaction writes one event. A dispatcher locks pending outbox
rows, publishes their envelopes to `media.events`, then marks delivery. Failed
transport keeps the row pending. A lost DB commit may redeliver the same event
ID, so the next worker must deduplicate before ACK.

| Follow-up file | What to study |
| --- | --- |
| `src/s3-objects.ts` | Standard AWS SDK, trusted HTTPS, conditional immutable writes, bounded streamed reads |
| `src/membership-grpc.ts` | Existing protobuf contract, verified client certificates, 1.5-second transport deadline |
| `src/outbox.ts` | TLS queue client, SKIP LOCKED dispatch and stable-ID recovery |
| `src/server.ts`, `src/routes.ts` | Optional local provider composition, readiness and graceful shutdown |
| `testing/server.ts`, `testing/compose.yaml`, `testing/Dockerfile` | Separate integration image; synthetic Identity/Groups decisions cannot enable production fixtures |
| `testing/s3-contract.ts` | Actual SDK over a TLS wire fixture; protocol checks are separate from a real bucket/IAM proof |
| `../../scripts/media-integration.ts` | Isolated gateway/queue tests and cleanup restricted to the random test actor/group |
| `../../tests/media-outbox-db.test.ts` | Concurrent dispatch, failed sends and a lost commit after transport acceptance |
| `../../tests/media-provider-config.test.ts` | Production refuses plaintext and malformed URLs cannot leak credential-bearing inputs |
| `Dockerfile`, `../../.dockerignore`, `../../package.json`, lockfile | Packaged protobuf, cached dependency layer and established SDK/client libraries |

Local evidence: 28 ordinary tests and 23 PostgreSQL tests; actual APISIX HTTPS,
upstream mTLS and membership gRPC; private filesystem original/retry/expiry;
eight completions produce one stream event/quota transfer; Valkey outage and
restart recover pending work; 10 MB synthetic upload and size limits pass.
The S3 HTTPS wire fixture also passes. See [the acceptance guide](testing/README.md)
for exact commands, fixture boundaries and cleanup.

Pending: deployed S3 role and bucket verification, deployed Identity/Groups/Valkey acceptance and independent review. See the [S3 staging guide](../../learning/media/03-s3-staging-iam.md).
Mobile automated tests resumed on its separate branch; emulator image/native
UI testing is blocked by interrupted downloads. Nothing in this follow-up is
pushed and no new PR is raised.

## MO-A03: what changed on 20 December

The reservation previously returned an upload grant without accepting bytes.
The new feature branch adds private uploads and a completion transaction. It
depends on unmerged Media PR #2; its own code is committed locally for review.

Follow one image:

1. Reserve its exact length using the existing POST photo route.
2. PUT its bytes with bearer authorization, `Upload-Token` and image MIME type.
   Membership is checked before reading a body capped at 12 MiB. Current policy,
   length and image signature must match the grant.
3. `objects.ts` writes a private staging file and atomically links the original.
   Its checksum makes an identical retry safe after a lost database response.
4. POST complete with a retry key. `uploads.ts` locks policy, album and photo,
   verifies the object, moves reserved quota to used, and saves the submitted
   status, one job event and retry receipt together.
5. Expiry releases abandoned reserved bytes once. A persisted cleanup marker
   lets deletion retry after a storage failure or process restart.

With six bytes reserved, ten completion requests leave `reserved=0`, `used=6`
and one job, even when clients use different retry keys. If the outbox insert
fails, the photo remains reserved and the retry can finish the transaction.
An outbox row is a durable intent to publish; it is not proof of Valkey delivery.

| Changed file | Why it changed |
| --- | --- |
| `migrations/003-upload-completion.sql` | Upload metadata, cleanup marker, completion receipts, unique photo-job index |
| `src/objects.ts` | Private filesystem provider, immutable retry, bounded reads/writes, signature checks |
| `src/uploads.ts` | Upload checks, completion/quota/outbox transaction and expiry deletion |
| `src/reservations.ts` | Transport cap and cleanup marker on expiry; group-scoped maintenance for isolated tests |
| `src/routes.ts` | Authenticated PUT upload / POST complete and parser error responses |
| `src/server.ts` | Demo-only storage composition, readiness and cleanup lifecycle |
| `src/swagger.ts` | Adds upload and complete to the local API explorer |
| `../../packages/server/index.ts` | Redacts Upload-Token from HTTP logs |
| `../../scripts/media.ts`, `media-db-tests.ts` | Migration 3 and opt-in upload DB suite |
| `../../tests/media-upload.test.ts` | Real file retries, path rejection, auth and HTTP body limits |
| `../../tests/media-upload-db.test.ts` | Actual PostgreSQL concurrency, HTTP flow, rollback and cleanup recovery |
| `../../tests/media-db.test.ts`, `media-swagger.test.ts` | Isolated expiry and updated Swagger contract coverage |
| `../../.env.example`, `../../README.md`, `README.md` | Storage configuration and run/study links |

Initial verification before the provider follow-up: Node 24 `pnpm check` (26 ordinary tests), migration 3 and
`pnpm media:test:db` (20 real PostgreSQL tests). The DB suite also verifies
schema-valid `photo.submitted` events and revoked-membership denial on retries.
The Media Docker image built; its actual mTLS runtime returned health 200,
unconfigured readiness 503 and unknown route 404. No public ports were opened.
The run guide explains commands, storage permissions and current trade-offs.

Current pending work is listed in the provider follow-up above. Image decoding,
EXIF removal and thumbnails belong to MO-A04. Original images stay private.

## MO-A02: previous increment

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

Local merge: `5b0afbe`. Implementation: `5cf2f70`. Published through PR #2 at
`dd80b92`; those commit IDs are historical study references.
See [the run guide](README.md) for commands, demo tokens and configuration.

## What is still pending

Real Identity/session checks, Groups mTLS membership, scoped admin/MFA proof,
Valkey outbox delivery and independent review. Hosted CI for PR #2 passed on
20 December. Image bytes/completion are covered by the MO-A03 increment above;
worker processing and downloads are upcoming work. Never present the
fixture demo as full integrated acceptance.

## Local object storage follow-up (21 December)

`pnpm media:storage up` provisions persistent RustFS behind trusted HTTPS.
`storage/compose.yaml` keeps objects in its own named volume; generated local
credentials/certificates stay ignored. `scripts/media-storage.ts` provisions
only the local bucket and probes retries, anonymous denial and deletion.
Media's existing S3 adapter handles both RustFS and future S3. Read
[the storage guide](storage/README.md) for commands, failures and migration.
Switching an endpoint does not copy existing objects: preserve exact keys and
verify copied bytes before moving database-backed traffic to S3.
