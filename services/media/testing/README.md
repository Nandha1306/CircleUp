# MO-A03 local provider and gateway acceptance

Run `pnpm media:integration` from the repository root with Node 24, Docker and
the dedicated `circleup_media` configuration in ignored `.env.local`. Apply
`pnpm media:migrate` first. Windows uses Git's OpenSSL; set `OPENSSL_BIN` if
your installation is elsewhere. The runner detects the normal Git location.

The runner creates its own two-day CA/workload certificates, random test
credentials, actor, group and organization override. It starts an isolated
Compose project with APISIX, the real Media handlers, private filesystem
storage and TLS Valkey. Ports 18446 and 16379 bind only to loopback. Other
service ports are not published. Tests never overwrite global Media policy.

Identity's bearer decision and Groups' membership **business data are fixtures**
in this separate test image. Membership calls still use the actual protobuf
contract and mutually authenticated gRPC transport. The normal Media image
does not contain this entrypoint. These checks cannot prove real sessions,
revocation, admin MFA or deployed Groups behavior.

The test covers gateway HTTPS and request forwarding, upstream mTLS, private
immutable creates/identical retries, changed-byte rejection, original URL
denial, completion retries, actual stream
delivery, quota accounting, expiry deletion, and queue outage/restart recovery.
It also transfers a 10 MB synthetic signature fixture and checks the policy and
12 MiB edge limits. This is upload plumbing, not real-photo decode/worker or
device performance acceptance.

Every run also exercises `S3PrivateObjects` over a local HTTPS wire fixture
using the actual AWS SDK: conditional writes, identical/changed retries, bounded
reads, trusted/untrusted CA behavior, key validation and deletion. The fixture
handles the SDK's operation query markers and checksum chunk framing; it does
not verify IAM/SigV4 authorization or prove a real bucket is private.

Set `MEDIA_TEST_OBJECTS=s3` before the command to enable the optional real S3
profile instead of filesystem storage. It starts the digest-pinned official
RustFS image and checks actual conditional object writes and anonymous denial
on loopback port 19000. The default local run avoids requiring that additional
image. The S3-provider profile remains pending until its image/download and
the deployment handoff are available; do not report fixture checks as that pass.

All deletion/expiry/outbox dispatch is restricted to this run's test group.
Cleanup removes only its Compose project/volume and its own database rows.
The generated CA, keys and final result live in ignored `.tmp/media-integration`.
Do not commit them. The certificate/proxy/provider settings must be supplied
independently for deployment; test credentials are never deployment examples.

For database-only failure/concurrency checks, run `pnpm media:test:db` (23 tests).
This also proves stable event IDs after a lost database commit following
transport acceptance. Outbox delivery is at least once. A worker must commit
deduplication by envelope `id` before acknowledging a Valkey message, reclaim
pending messages and dead-letter exhausted processing retries (MO-A04).

Provider protocol references: [S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html),
[node-redis connection configuration](https://redis.io/docs/latest/connect/clients/nodejs/),
and [RustFS TLS configuration](https://docs.rustfs.com/en/integration/tls-configured).

On 20 December, the default local run passed: S3 wire fixture, gateway HTTPS/
mTLS membership, one job across eight completion requests, expiry deletion,
Valkey outage/restart delivery and the 10 MB synthetic upload/size-limit checks.
All test containers, the isolated queue volume and test-owned DB rows were
cleaned up. The real S3 image transfer repeatedly stalled; its optional profile
has not passed and is not claimed.

Deployed acceptance remains pending: Mohan confirmed there is no DevOps
Identity/Groups/storage/Valkey handoff yet. Do not mark Stage A Done from
this local test. Native mobile evidence is tracked separately on the Mobile branch.
