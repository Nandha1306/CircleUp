# Media — MO-A02 policy/reservations and MO-A03 upload/completion

Read the short [study guide](STUDY.md) for the problem, request flow and file map.

MO-A03 extends the Media policy and reservation foundation with private uploads, completion and outbox delivery. Both increments integrate into `release`.

See the [release integration lesson](../../learning/media/01-release-integration.md) for shared dependencies and readiness checks.

## Request and data flow

`POST /v1/groups/:groupId/photos` authenticates through an injected Identity
adapter, checks Groups membership, then reads Media's policy in the same
transaction that reserves quota. Region/organization come from the trusted
membership decision, never request headers. Inactive membership returns 404,
unavailable group features return 403, and failed adapters return 503. Peer calls
have a two-second application deadline; real adapters must also implement
transport deadlines/cancellation.

`access.ts` defines the adapter contract. The demo uses guarded Identity/Groups
fixtures. Real token/session verification, scoped admin MFA and deployed mTLS
membership access remain integration dependencies. Demo mode requires `CIRCLEUP_LOCAL=1`,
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
and retry receipt together. The optional dispatcher publishes committed rows to
the producer's TLS Valkey stream; persisting an event alone does not publish it.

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
and retried reservations, byte uploads and completion. Future approved-photo
reads must retain membership checks.

## MO-A03 private upload and completion

After reserving the exact file length, PUT raw bytes to the returned `uploadUrl`
with bearer authorization, its `Upload-Token`, and the reserved image MIME type.
JPEG, PNG and WebP are supported. Membership is checked before buffering, and
the body has a hard 12 MiB ceiling matching APISIX; Media policy may be smaller.
Reservations also enforce that ceiling to avoid granting an unusable upload.
The handler buffers one bounded file, rather than streaming it. Allow for this
per-request memory and cap concurrent requests at deployment.

Upload checks the caller, reservation expiry, token, current enabled/image-size
policy, actual length, MIME type and container signature. Identical retries
return 204; changed bytes return 409. A bad payload leaves the reservation
available for correction until expiry. Container signatures are not proof of
a safe image: MO-A04 now provides full decoding, pixel limits and EXIF removal; see the worker guide.

POST `/v1/groups/<group>/photos/<photo>/complete` with bearer authorization and a
16–512 character `Idempotency-Key`; send no body. A current member must also be
the original uploader. Media verifies the private original against its recorded
length and checksum. It moves reserved bytes to used, marks the photo submitted,
inserts one `photo.submitted` outbox event and saves the completion receipt in
one transaction. An outbox/receipt failure rolls back all database changes.
Same-key retries replay 202; a different key for that photo still creates no
second job. Reusing a key for another photo returns 409. Membership and enabled
policy are checked on retries as well. A successful receipt remains a record
of acceptance even if later worker processing changes the photo status.

Policy reads take the shared policy lock and mutations lock album before photo,
matching reservation/expiry lock order. Completion rechecks the current image
limit before first submission. Lowering group quota blocks new allocations;
completion transfers bytes already counted in `used + reserved`, adding no new
allocation. The album lock is held during bounded storage I/O, so uploads in one
group serialize. A remote provider must implement transport timeouts and should
be reviewed for this throughput trade-off before production use.

The guarded demo uses `FilePrivateObjects`, rooted at `MEDIA_OBJECT_ROOT`
(default `.tmp/media-objects`). Only Media may write this private directory;
do not mount it in a public web server. Keys are server-generated, path-checked
and never returned as public URLs. Staging plus an atomic hard link publishes
an immutable original; the filesystem must support hard links. An identical
upload can recover after bytes were written but the DB response was lost.
This local adapter is development evidence; production durable storage,
power-loss durability/backup and provider integration remain pending.

`S3PrivateObjects` provides the durable-provider boundary. It uses the standard
AWS SDK credential chain, trusted HTTPS, bounded streamed reads and conditional
`If-None-Match: *` writes. Identical retries compare checksums, while different
originals return 409. Configure a **private** bucket with Block Public Access
(where supported), least-privilege object access, encryption and backup/restore
policy through DevOps. Startup checks access to an existing bucket; it never
creates a deployment bucket or changes its access policy. Readiness is not a
substitute for an independent bucket privacy/configuration review.

`GrpcMembership` calls the existing CheckMembership contract over mTLS with a
1.5-second transport deadline. It never trusts browser identity headers.
Connected mode now uses the shared verified Identity/session hook and scoped Media admin grants. Configure its public key, live session-status peer and Groups mTLS peer using [config.example.env](config.example.env). Unconfigured startup remains fail-closed.

`OutboxDispatcher` locks small batches with `FOR UPDATE SKIP LOCKED`, sends
envelopes as the `event` JSON field in `media.events`, then records `published_at`.
Failed sends remain pending. If transport succeeds but the database commit is
lost, retry may deliver the same envelope ID again. This is at-least-once
delivery: the MO-A04 consumer must deduplicate before ACK. The dispatcher does
not trim the stream or silently discard failed rows. Multiple instances may
dispatch concurrently; use a bounded batch and transport deadlines.

For guarded local demo or connected member mode, provider configuration includes:

```text
MEDIA_S3_ENDPOINT=https://configured-private-s3-host
MEDIA_S3_BUCKET=your-private-bucket
AWS_REGION=your-region
MEDIA_S3_CA_FILE=path/to/provider-ca.pem
MEDIA_VALKEY_URL=rediss://configured-private-valkey-host:6379
MEDIA_VALKEY_CA_FILE=path/to/valkey-ca.pem
MEDIA_VALKEY_CERT_FILE=path/to/media-client-cert.pem
MEDIA_VALKEY_KEY_FILE=path/to/media-client-key.pem
MEDIA_GROUPS_GRPC_ADDRESS=configured-groups-host:9102
MEDIA_GROUPS_CA_FILE=path/to/ca.pem
MEDIA_GROUPS_CERT_FILE=path/to/media-client-cert.pem
MEDIA_GROUPS_KEY_FILE=path/to/media-client-key.pem
```

An admin can see a reported photo only when Media can ask Admin for an open report:

```text
MEDIA_ADMIN_GRPC_ADDRESS=configured-admin-host:9111
MEDIA_ADMIN_CA_FILE=path/to/ca.pem
MEDIA_ADMIN_CERT_FILE=path/to/media-client-cert.pem
MEDIA_ADMIN_KEY_FILE=path/to/media-client-key.pem
```

Without them `GET /v1/admin/photos/:photoId/preview` answers 503 and the rest of
Media works. An admin removal also sends `photo.removed_by_admin`; see
[the admin lesson](../../learning/services/admin/01-reports.md#seeing-and-removing-a-reported-photo).

These are illustrative names. Staging uses the [workload role and AWS settings](../../learning/media/03-s3-staging-iam.md). Keep credentials in the workload credential provider;
never in public client settings or Git. Omit a CA override only when the normal
system trust store already trusts the provider. Certificate checks stay enabled.
Plaintext providers are permitted only on loopback in explicit local mode.

Every 30 seconds, expiry releases reserved quota once and marks objects for
deletion. Deletion failures retain their marker and retry after restart. Each
sweep deletes at most 100 expired originals, including their interrupted staging
files. New reservations also reclaim expired quota. Original files for submitted
photos are retained for MO-A04; that worker must handle terminal cleanup,
including leftover staging files after an interrupted submission. No original
download endpoint is exposed. Configured Valkey delivery runs independently of
API completion. Worker processing is separate from transport acceptance.

## Files, migrations and configuration

- `migrations/001-reservations.sql`: albums and reservation metadata.
- `migrations/002-policies.sql`: policy, audit, outbox and retry receipts.
- `migrations/003-upload-completion.sql`: upload metadata, completion receipts,
  cleanup markers and the unique submission-job index.
- `policies.ts`: validation, inheritance, versions and atomic edits.
- `reservations.ts`: locked quota accounting, grants and expiry.
- `objects.ts`, `uploads.ts`: private file adapter, bounded upload, completion
  transaction and retryable expired-object deletion.
- `s3-objects.ts`, `membership-grpc.ts`, `outbox.ts`: private provider adapters,
  bounded mTLS RPC and concurrent/retryable stream dispatch.
- [`testing/README.md`](testing/README.md): isolated gateway/provider acceptance,
  fixture boundaries, cleanup and deployed handoff requirements.
- `access.ts`, `routes.ts`: provider boundaries and HTTP problem responses.
- `server.ts`, `database.ts`: lifecycle, bounded DB connections and cleanup.
- `swagger.ts`, `demo.ts`: local review UI and guarded fixture adapters.
- `Dockerfile`: bundles the server with a distinct runtime import alias and checks the emitted JavaScript syntax before creating the runtime image. The image includes `internal.proto` and `openapi.json` under `docs v2/`, because the shared member-auth and Swagger code read those repository paths. `/docs` and `/openapi.json` exist only in local demo mode.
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
409. For an actual upload reserve the exact local image byte count, PUT that
file using its grant, then complete as described above. Swagger exposes all
three steps. Grants expire after 15 minutes; failed allocations roll back quota.

`/healthz` is process liveness. `/readyz` requires configured adapters and the
reservation, policy, audit, outbox and receipt tables plus configured private
storage; missing migrations, DB failures or unwritable storage produce 503.
The normal server remains unconfigured/fail-closed without real adapters.
If readiness fails, check the database, migrations and storage permissions.
Disabled-policy 403 needs an authorized edit, not a restart. A stale edit needs
a reload, and a changed request needs a fresh key. Never expose DB errors,
credentials or coordinates in logs or review screenshots.

## Verification and remaining acceptance

```sh
pnpm check
pnpm media:test:db
pnpm media:integration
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

Real Identity/session authorization and Media-scoped MFA policy activation now have local cross-service proof. Deployed Groups/storage/Valkey configuration and independent review remain pending. MO-A03's initial
local implementation adds upload/completion and durable job records. Migration
3 was applied to the dedicated local DB on 20 December; all 20 PostgreSQL tests
passed, including HTTP reserve/upload/complete, concurrent same/different-key
completion retries, quota movement, outbox rollback, missing originals,
disabled/lowered policy and expiry deletion recovery. `pnpm check` passed with
26 ordinary tests on Node 24. The MO-A03 Media Docker image also built and its
actual runtime passed mTLS probes: health 200, unconfigured readiness 503 and
unknown route 404, with no public container ports. This checks bundle startup
and fail-closed readiness; it is not gateway-to-upload acceptance. The PostgreSQL suite is opt-in and is not run by
ordinary hosted CI. Tests use temporary storage and their own groups/organization;
they never reset global policy or delete another feature's files.

The provider follow-up adds 3 real PostgreSQL outbox tests (23 total) and two
provider-configuration regression tests (28 ordinary tests total). The local
gateway acceptance run passed on 20 December: actual APISIX HTTPS/upstream mTLS,
membership gRPC transport, private filesystem uploads, eight completion retries
producing one stream event/quota transfer, expiry deletion, Valkey outage/restart
delivery, and 10 MB synthetic upload plus oversize rejection. The actual AWS SDK
also passed the local S3 HTTPS wire fixture. See the testing guide for the
fixture boundaries and the unverified optional real-S3 profile. Hosted CI does
not run these opt-in provider/database tests automatically.

MO-A03's deployed acceptance and independent review remain pending. The connected adapter uses the established Identity/session contract. The 23 December S3 handoff is documented in the [staging guide](../../learning/media/03-s3-staging-iam.md). MO-A04 is image processing; MO-A05 is album/download
screens. Native mobile testing remains deferred in an isolated Mobile branch checkout;
its device evidence is separate. No claim of full Stage A completion is made.

For persistent local S3-compatible storage, see [the RustFS setup guide](storage/README.md).

MO-A04 implementation is described in the [image worker guide](worker/README.md) and [study notes](worker/STUDY.md).

MO-A05 implements authenticated album/status/content reads and web/native screens. See [the album guide](album/README.md) and [study notes](album/STUDY.md).

## Connected member integration

Use MEMBER_JWT configuration to select real member mode. MEDIA_DEMO_MODE is a separate synthetic mode and cannot be combined with it. Uploads remain disabled until an authorized policy edit confirms limits. Run `pnpm integration:verify` from the root for the isolated gateway/browser journey. See the [learning walkthrough and limitations](../../learning/tasks/05-integration.md). Production email/device/provider acceptance remains separate.
