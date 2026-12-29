# Single DevOps member handoff

> Written for the first six services in December. For the current list of processes, settings and certificates, use [Staging](../docs%20v2/12-staging.md).

Ishwarya owns this operational handoff. Her eight dated assignments IS-A01
through IS-A08 are in the current Stage A Team and DevOps workbook, with 23
estimated hours and Nandha as reviewer. Daily checkpoints are staging inputs
and stores on 18 December, trust and deployable foundations on 19 December,
observability and restore on 20 December, and candidate/rollback/demo on
21 December. Confirm capacity and missing access at kickoff. Actual dates and
results remain editable and must be supported by evidence.

Keep Pavi's PR #1, Mohan's PR #2 and Niviya's PR #3 open. Their database
foundations are useful inputs to deployment. Follow the workbook's PR Review
tab for required developer corrections before accepting their images or
readiness. Ishwarya provisions the databases and runs supplied migrations;
the feature owners fix application dependencies, handlers and readiness.

## Current boundary

The application team supplies six independently built Stage A API starters,
the API/protobuf/event contracts, Dockerfiles, generated local APISIX routing,
development TLS, transport fixtures and GitHub Actions CI. The updated design
assigns policy storage and enforcement to Identity, Groups, Location and Media.
The admin UI calls each domain's policy endpoints through APISIX.

The feature handlers, persistence, migrations, background media processing and
business authorization are still developer work. The local gateway transport
fixture echoes synthetic requests so routing can be verified before those
features are complete. Domain endpoint presence in OpenAPI is a contract.

## First run on a development workstation

Install Node 24, pnpm 10.28.2, Docker Compose v2 and OpenSSL. Run from the root.
The setup uses Git for Windows' OpenSSL path on Windows. Set OPENSSL_BIN to the
actual executable if installed elsewhere.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm gateway:setup
docker compose -f gateway/compose.yaml config --quiet
docker compose -f gateway/compose.yaml -f .tmp/gateway/test-compose.json up -d --build
pnpm gateway:test
docker compose -f gateway/compose.yaml -f .tmp/gateway/test-compose.json down
```

The fixture suite checks route destinations, request bodies, headers, private
probe exclusion, edge TLS trust and WebSocket forwarding. It tests transport
independently of actual login, storage, membership and media behavior.

Local verification completed for all 41 REST transport routes and the WebSocket
upgrade, including rejection of a backend caller without a client certificate.
All six application images also built, booted and answered through APISIX.
Feature routes currently return Fastify's unimplemented-route response until
their owning developers register the business handlers.

To run actual starter processes after stopping the fixture stack, use
pnpm gateway:up. All service ports stay private. Local APISIX maps 18443 to its
TLS listener 9443. Select gateway mode with pnpm web --mode gateway or
pnpm admin --mode gateway. The Vite configs use the generated development CA.
Production clients must use the deployed HTTPS gateway origin.

## Environment work in priority order

1. Agree on staging hostname, runtime, deployment owner and capacity. Use the
   candidate commit and record every service image digest in the release record.
2. Provision PostgreSQL, TLS Valkey and private object storage with separate
   service credentials and least-privilege access. Feature owners provide the
   connection variable names and migrations when their implementation is ready.
3. Supply staging certificates and secrets through the environment's secret
   management system. The local development CA is a workstation test artifact.
   Define certificate renewal and rotation and test loss of trust before rollout.
4. Apply APISIX routes for the six inventory ports. Use public HTTPS 443 in
   staging and private mTLS upstreams. Keep management interfaces and stores
   private. The local file-provider configuration is the routing reference.
5. Configure one-off migrations, graceful deployments and smoke checks for each
   service as the owners deliver them. Probe success currently covers process
   health. Add real dependency readiness before accepting a feature deployment.
6. Collect structured logs, request IDs, readiness failures, outbox age and
   consumer lag. Add alerts linked to a runbook with an accountable owner.
7. Automate encrypted database/object backups. Restore into a separate test
   environment and record measured recovery time and data loss with feature
   owners reconciling membership, quotas and balances.

## Ports and dependencies

| Runtime | Private API port | Dependencies delivered by feature owners |
| --- | --- | --- |
| Identity | 8101 | Identity DB, Valkey, email delivery contract |
| Groups | 8102 | Groups DB, Valkey, Identity eligibility RPC |
| Realtime | 8104 | Valkey, Groups membership RPC |
| Location | 8105 | Location DB, Valkey, Groups membership RPC |
| Media | 8106 | Media DB, Valkey, private object storage |
| Notifications | 8107 | Notifications DB, Valkey, email/SMS provider |

gRPC ports 9101 and 9102 are reserved for private Identity and Groups decisions.
The current starters bind the API ports only. Media's future worker runs in a
separate container command and uses Media-owned credentials and data.

## Release and acceptance handoff

The application team owns PR review, CI, Dockerfiles, migrations and application
tests. The DevOps member owns environment deployment, production trust, secrets,
networking, monitoring and recovery. Each feature delivery must include its
configuration contract, migration and rollback constraints, image digest and
smoke test. Stop a rollout if dependency readiness or a required smoke check fails.

Retain the previous tested image digests and deploy those for rollback only after
checking schema compatibility. Keep release tags and database backups with their
timestamps. Use .github/RELEASE.md for source recovery and credential revocation.

Before Stage A sign-off record the real web/Android gateway URL, evidence of
private service ports, tested certificate checks, deployment smoke results,
rollback rehearsal and outstanding application blockers. Stage B adds call media
infrastructure, full load evidence and wider operational dashboards.
