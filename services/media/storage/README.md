# Local S3-compatible storage (MO-A03)

RustFS supplies a private development bucket through A03's existing AWS SDK
adapter. The previously attempted official MinIO community images were unavailable.

Requires Node 24, Docker/Linux containers, installed dependencies and OpenSSL
(Git for Windows includes it). Run from the repository root:

```sh
pnpm media:storage up
node --env-file=.env.local --env-file=.tmp/media-storage/media.env --import tsx scripts/media.ts demo
```

The setup generates private credentials and a 90-day CA/server certificate under
ignored `.tmp/media-storage`, starts HTTPS on localhost:19001, creates a bucket
and checks immutable writes, identical/changed retries, reads, anonymous denial
and deletion. Only its random probe object is deleted. Successful evidence is
saved in `.tmp/media-storage/result.json`. The demo uses the existing local DB
and guarded fixture Identity; apply Media migrations first.

`pnpm media:storage down` stops this project and retains its named volume and
credentials. Never delete credentials while retaining objects you need. Never
commit generated files or use developer root credentials in deployment. Renew
expiring certificates with the same CA and restart storage. Check Docker, port
19001, image access and certificate validity if setup fails.

## Flow and files

Media validates the upload caller/token/limits and stores a private original
through `S3PrivateObjects`. Completion transfers quota and commits its outbox
event. No public original URL is added.

- `scripts/media-storage.ts`: repeatable provisioning and provider checks.
- `services/media/storage/compose.yaml`: pinned image, TLS, loopback and volume.
- `services/media/src/s3-objects.ts`: shared bounded conditional S3 operations.
- `services/media/testing/compose.yaml`: disposable full integration stack.

For full acceptance in PowerShell, set `$env:MEDIA_TEST_OBJECTS = 's3'`, run
`pnpm media:integration`, then `Remove-Item Env:MEDIA_TEST_OBJECTS`. That runner
uses port 19000 and fresh test credentials, never the persistent bucket on 19001.

## Switch to deployed S3

The 23 December handoff supplies the private bucket and workload role settings. See the [staging guide](../../../learning/media/03-s3-staging-iam.md) for permissions and verification.
`MEDIA_S3_CA_FILE` is only needed for a custom CA. AWS uses system trust.
No API or database migration is required to change providers.

Copy existing originals with exact keys/bytes and verify them before switching
endpoints during a controlled write pause. Existing DB records must not point
to an empty bucket. Retain old objects until verification finishes.

Deployed Identity/session/MFA, Groups, AWS IAM/encryption verification and independent review remain pending. Mobile testing remains deferred.

References: [RustFS TLS](https://docs.rustfs.com/en/integration/tls-configured),
[MinIO distribution](https://github.com/minio/minio#readme).

## Verification on 21 December

Full code checks passed (28 automated tests), and all 23 PostgreSQL tests passed.
Persistent RustFS execution remains unverified: Docker Hub and GHCR layer
transfers stalled, and attempts were stopped. Retry `pnpm media:storage up`
when downloads recover. Do not describe the new RustFS setup as accepted yet.

The existing private filesystem backend can be used now: omit MEDIA_S3_ENDPOINT
and run `pnpm media:demo` with the configured local database. Originals stay
under MEDIA_OBJECT_ROOT (default .tmp/media-objects) with no public file route.
Keep that directory backed up while needed. This is single-host development
storage. The S3 migration instructions above apply to these originals too.

The 21 December gateway run also passed with private filesystem storage: HTTPS/
mTLS, completion retries and quota transfer, expiry cleanup, Valkey outage/
restart delivery and the 10 MB synthetic upload/size checks. Test containers
and test-owned database rows were cleaned up. RustFS remains unverified.

PR #28 was open for Niviya and Nandha review on 21 December. The S3 handoff arrived on 23 December. RustFS runtime verification is still
pending the image download. Local filesystem checks passed; mobile remains deferred.
