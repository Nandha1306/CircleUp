# MO-A04 image worker

A separate Media process consumes `photo.submitted` from `media.events`. It
fully decodes JPEG/PNG/WebP, rejects unsafe input, auto-orients, strips metadata,
and writes private approved WebP plus a thumbnail. Raw originals never become
approved content. Album/content HTTP screens remain MO-A05.

## Start

Use Node 24, PostgreSQL `circleup_media`, TLS Valkey and private storage. Apply
`pnpm media:migrate` (append-only migration 004) before starting the worker.
Configure the same database/storage/Valkey settings as the API. Use the same
object root when running locally. File storage needs explicit
`CIRCLEUP_LOCAL=1` outside production. S3 uses MEDIA_S3_ENDPOINT,
MEDIA_S3_BUCKET, AWS_REGION and SDK credentials; custom CA uses MEDIA_S3_CA_FILE.
Queue settings are MEDIA_VALKEY_URL (rediss), MEDIA_VALKEY_CA_FILE and optional
MEDIA_VALKEY_CERT_FILE / MEDIA_VALKEY_KEY_FILE. Do not disable TLS verification.

```sh
pnpm media:worker
node --env-file=.env.local --import tsx services/media/src/worker.ts --check
docker build -t circleup-media:mo-a04 -f services/media/Dockerfile .
```

Container command: `node worker.mjs`. Run it separately from `node server.mjs`,
with no published ports, a read-only root filesystem, workload certificates
mounted read-only and a memory/CPU limit (start with 512 MiB and one CPU).
`node worker.mjs --check` probes DB schema, object storage and queue and exits.
Readiness failure exits nonzero. SIGTERM/SIGINT stop polling, finish the current
bounded job, close connections and exit. Allow at least 30 seconds shutdown.
The worker independently flushes its outcomes through the PostgreSQL outbox.
Production requires private S3; it never activates API demo authorization.

## Processing and safety

- Input ceiling: 12 MiB, matching A03/gateway; A03 also enforces image byte policy.
- Decoded ceiling: 40 million pixels; one frame only. JPEG/PNG/WebP signatures
  must match the declared type. Corrupt/truncated inputs are rejected.
- Sharp uses strict decoder warnings, native concurrency one and no global
  image cache. Decode/encode operations have five-second native timeouts.
- Auto-orientation runs before re-encoding. EXIF, GPS, XMP and ICC metadata are
  omitted. Approved output uses WebP quality 85; thumbnail quality 75, fits
  inside 320 x 320 and never enlarges smaller photos. Outputs remain private.
- Width/height, derivative keys and ready status commit together. Downloads
  must later select only these approved keys for ready photos (MO-A05).
- Quota remains charged at the submitted source size for approved photos.
  Derived files add physical overhead; configure storage capacity separately.
- Rejection releases used quota exactly once, emits photo.rejected and records
  cleanup pending. The API's expiry sweep also retries deletion of rejected
  originals/partial derivatives. Keep the API cleanup scheduler running.

## Durable delivery and recovery

Consumer group `media-image-worker-v1` starts at stream beginning. Every worker
has a unique consumer ID. It claims abandoned messages after 60 seconds before
reading new work. RESP2 arrays and node-redis RESP3 object replies are supported.

Album-before-photo locks serialize same-photo jobs. Outcome status, one event
and the event-ID dedup receipt commit in one PostgreSQL transaction before ACK.
A lost ACK is safe. Different event IDs for one terminal photo record receipts
without producing another outcome or changing quota. Immutable derivative keys
let a restarted job reuse identical writes after a database/storage outage.
Missing storage stays retryable instead of approving or deleting the photo.

After five persistent failures for a queue message, the worker writes
`media.events.dead` with stable sourceMessageId, reason and attempt count, then
records dead lettering before ACK. Raw event bodies/provider errors never enter
logs or the dead-letter stream. A crash around DLQ/ACK can duplicate a DLQ entry;
operators deduplicate sourceMessageId. Unfinished photos remain submitted and
charged until operators repair dependencies and replay the original valid
photo.submitted envelope from the producer stream/outbox. Inspect only authorized
service data. Do not acknowledge/drop jobs merely to empty a pending list.
Repeated stream entries with the same stable event ID remain safe on replay.
Set retention/backups for both Media streams and worker receipt/failure tables.

## Files and tests

| File | Purpose |
| --- | --- |
| src/image-processing.ts | Decode bounds, metadata removal and derivatives |
| src/image-worker.ts | DB locks, outcome/dedup transaction and quota |
| src/image-consumer.ts | Stream polling, reclaim, attempts, DLQ and ACK |
| src/worker.ts | Configuration, readiness, polling and shutdown |
| migrations/004-image-worker.sql | Derivative columns and durable worker state |
| scripts/media-worker-tests.ts | Isolated TLS queue and dedicated DB acceptance |
| tests/media-worker.test.ts | Real decoder and event boundary checks |
| tests/media-worker-db.test.ts | Concurrent processing, failures and queue recovery |

Run `pnpm check`, `pnpm media:test:db` and `pnpm media:test:worker`.
The last command needs Docker/OpenSSL and creates fresh two-day test certificates
under ignored .tmp/media-worker-tests. Only a random test group, its rows/files
and its named test container are removed. Loopback port 16479 must be free.
No deployed data, global policies or existing queues are reset. Ordinary CI skips
DB/queue tests; opt-in commands execute them explicitly.

Source/decoder reference: [Sharp security](https://sharp.pixelplumbing.com/security/).
If a provider/DB fails, repair it and let pending entries reclaim. A decode
rejection is terminal; upload a corrected source with a fresh photo reservation.
Schema rollback is additive: old A03 APIs can keep working, but stopping the
worker leaves submitted photos pending. Preserve receipts, outcomes and objects.
Do not drop migration 004 while worker containers or approved-content readers run.

The S3 handoff is documented in the [staging guide](../../../learning/media/03-s3-staging-iam.md). Deployed acceptance remains pending. S3-compatible RustFS
runtime validation still awaits image download recovery. Mobile testing remains
pending at Mohan's request. These limits do not prevent local worker acceptance.

## Local acceptance on 21 December

`pnpm check` passed all 33 ordinary tests, lint/types/contracts and web/admin
builds. `pnpm media:test:db` passed 27 PostgreSQL tests. The isolated TLS worker
suite passed all five tests, including concurrent jobs, rejected quota/cleanup,
storage rollback/restart, missing originals, lost ACK replay, reclaim and DLQ.
`pnpm media:test:worker --image` additionally verified the configured container
command against actual PostgreSQL/storage/TLS Valkey with a read-only root and
512 MiB/one CPU limits. The Linux image built; native Sharp ran as UID 1000,
and unconfigured worker readiness exited nonzero. These are author-run local
results; deployed provider acceptance and independent review remain pending.
