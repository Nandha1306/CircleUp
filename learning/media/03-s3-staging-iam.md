# 03 · S3 staging readiness

[Previous: Albums](02-album-integration.md) · [Next: photo deletion](04-photo-deletion.md) · [Media learning path](README.md)

## What changed

The API and image worker already construct [S3PrivateObjects](../../services/media/src/s3-objects.ts).
The staging handoff supplies an AWS endpoint and workload role. The existing adapter
uses the SDK's default credential chain. No access keys or custom provider are
passed by the application.

| Before | Staging |
| --- | --- |
| Local RustFS with developer credentials and a local CA | AWS S3 with system TLS trust and a workload role |
| Existing conditional write, read and delete | Same operations, with bucket-default encryption |
| Local wire and provider tests | Role-chain wire test and optional storage probe, deployed verification pending |

The constructor creates the SDK client with the endpoint and region. The SDK
resolves credentials when it sends a request. See the
[AWS credential guide](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html).

```ts
await this.client.send(new HeadBucketCommand({ Bucket: this.options.bucket }), { abortSignal: AbortSignal.timeout(5000) });
```

This readiness request checks access to the configured bucket. The timeout bounds
the request. The same adapter handles conditional creates and compares the
stored bytes on a retry. A missing object returns undefined on a 404. Other
errors propagate so access failures cannot look like missing photos.

## Staging configuration

The [nonsecret environment example](../../services/media/staging.example.env)
contains the storage settings. The confirmed 23 December handoff is
`MEDIA_S3_ENDPOINT=https://s3.ap-south-1.amazonaws.com`,
`MEDIA_S3_BUCKET=circleup-media-123` and `AWS_REGION=ap-south-1`.
Use production mode and disable local/demo modes. Do not configure access keys,
a custom CA or disabled TLS verification. Both processes need access to the
assigned role's workload credentials. Remove any static AWS credential variables
from the deployment environment.

For an EC2 instance profile, DevOps must make IMDSv2 reachable from both
containers. An instance role alone does not establish that network path.
AWS recommends a metadata response hop limit of 2 for container hosts; keep
IMDSv2 required and have DevOps apply the appropriate host configuration.
See [AWS instance metadata configuration](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-IMDS-new-instances.html).

DevOps supplies the same server role to the API and worker. Its policy permits
`s3:ListBucket` on `arn:aws:s3:::circleup-media-123` for HeadBucket and
`s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on
`arn:aws:s3:::circleup-media-123/private/groups/*`. A prefix condition on
ListBucket can prevent HeadBucket because it has no prefix parameter.

The handoff specifies private Block Public Access, versioning enabled and
bucket-default SSE-S3 (AES256). The application sends no ACL or encryption
headers. No KMS configuration is required. No lifecycle rule is configured.
A normal delete creates a delete marker in a versioned bucket and hides the
current object. Older versions remain. See
[AWS DeleteObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html).
DevOps must decide retention and eventual removal of noncurrent versions.
The application has no version-delete operation.

## Verification

Run the local role fixture with `pnpm exec vitest run tests/media-s3-role.test.ts`.
It exercises actual SDK signing with invented temporary credentials served over
loopback through a container-credential endpoint. EC2 instance-profile/IMDSv2
connectivity is still a staging check. It checks conditional retry, denied access and deletion without a
version ID. It cannot establish real IAM permissions, encryption or versioning.

After deployment, an operator may explicitly opt into the storage-only probe
inside the media image with `MEDIA_S3_STAGING_PROBE=1 node s3-probe.mjs`.
Set the three staging variables and provide the workload role first. The probe
creates a synthetic PNG under random group and photo IDs, retries it, reads it,
deletes it and checks current absence. Failed writes also trigger scoped cleanup.
It can leave noncurrent versions or delete markers until DevOps sets retention.
It prints only a result or safe stage/status/request ID. It does not change
bucket configuration. The source equivalent is `pnpm media:s3:probe` with the
same opt-in and environment.

The probe's cleanup follows the same key even if a write response is lost:

```ts
if (mayExist) {
  try { await objects.remove(key); }
  catch { console.error(JSON.stringify({ stage: 'cleanup', ok: false })); }
}
objects.close();
```

`mayExist` becomes true before the first write. A failed response cannot tell
us whether S3 stored the bytes, so the `finally` block attempts cleanup of
that one synthetic key. `await` waits for the operation; `catch` reports only
a safe category. `close` releases the SDK's connections. This cleanup never
lists the bucket or deletes somebody else's photo. It is still a logical
delete on this versioned bucket.

For full acceptance, deploy the same image for the API and `node worker.mjs`
with existing database migrations, Identity/session and Groups connectivity,
Valkey and TLS settings. Check readiness, upload and complete a valid group
photo, wait for processing, download its thumbnail through the authorized path,
check unauthorized access, and clean up the test photo. Record image digest,
commit, timings and safe AWS request IDs. Real staging verification remains
pending until these checks run with the deployed role.

## Flow exercise

Trace a lost PUT response. The retry sends `If-None-Match: *`. If S3 reports
a conflict, the adapter reads the current object and compares its content hash
with the input. A matching hash permits the retry; a mismatch fails.

## Local evidence and DevOps reply

Verified on 23 December 2026, based on release `826c12c`, in
`feat/media-s3-staging-role`:

- Four focused role/probe tests and TypeScript checks passed.
- `pnpm check` passed: lint, types, contracts, 335 tests and server/web/admin
  builds. Another 112 opt-in integration tests were skipped. The first full
  run exhausted local memory while Docker built; the successful run followed
  the completed build with temporary Vitest max/min fork and thread counts
  all set to 1. `OPENSSL_BIN` selected the installed local OpenSSL executable.
- `docker build -f services/media/Dockerfile -t circleup-media:s3-staging-role .`
  passed, including syntax checks for API, worker and probe bundles. Running
  the packaged probe with `--network none` and no opt-in returned the expected
  safe configuration failure, confirming it does not run accidentally.
- The diff review found no outstanding issue in this increment. No AWS staging
  call or deployment was performed. Git publication is authorized by Mohan;
  peer review, hosted CI, merge and deployment remain separate acceptance gates.

Suggested reply for DevOps:

> Confirmed: API and worker use the AWS SDK default credential chain. No
> static access keys are required. We will use the supplied ap-south-1
> endpoint and bucket, system TLS trust and bucket-default SSE-S3. Please
> make the role credentials reachable from both containers. After review,
> merge and deployment, we will run the storage and full photo journey
> together. Cleanup verifies current-object absence; noncurrent-version
> retention remains a DevOps lifecycle decision.

```text
Task ID: MEDIA-S3-01
G Status: Partially implemented
J Blocker: Joint AWS acceptance requires reviewed merge and DevOps deployment with the assigned role.
O Completed work: Default credential-chain fixture proof, storage-only staging configuration, opt-in packaged probe, image build and learning/runbook updates.
P Remaining work: Teammate review, hosted CI, merge, deployment and real AWS upload/worker/thumbnail/download/cleanup acceptance.
Q Evidence: 23 Dec 2026; four focused tests; pnpm check passed (335 passed, 112 skipped); image build and no-network opt-in guard passed; git diff --check passed. Base 826c12c; branch feat/media-s3-staging-role; implementation SHA is recorded in the PR.
```
