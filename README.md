# CircleUp · Stage A

The original [public task Tracker](https://docs.google.com/spreadsheets/d/1QQPGrBOUH8EN3gBO4m1HdLQDOyrNzI8y/edit?gid=1457933889#gid=1457933889) owns current task status and yellow MVP scope. Local Excel files are dated planning snapshots. Current web/mobile work follows the [approved UI baseline](learning/clients/ui-baseline.md).

Use `D:\fullstack-project` as the primary release checkout after reconciliation. Separate `.tmp` worktrees keep their own branches and indexes; a PR merge does not update another checkout automatically. See [safe reconciliation and recovery](learning/git-and-ci/02-worktree-reconciliation.md) before switching a dirty workspace.

Start with the [learning handbook](learning/README.md) for beginner explanations, service guides and practical exercises. Every implementation change must update its matching lesson so you can explain and modify the code independently.

[CI runner lessons](learning/git-and-ci/README.md) explain browser test runner requirements.

This is the local starter for two MVP sprints. The [Excel tracker](docs%20v2/CircleUp%20-%20Stage%20A%20-%20Team%20and%20DevOps.xlsx) retains historical ownership, estimates and story IDs. Use the public Tracker above for current work; earlier planning documents use the previous split.

## Start locally

For the connected Identity OTP/registration demo, follow the [Identity setup guide](services/identity/README.md#run-the-connected-na-a01-demo). It uses PostgreSQL and a guarded fake mailbox; its session-shaped response is a development fixture, not real authentication.

For real gateway integration, follow the [local APISIX setup](gateway/README.md). Generate local certificates, start the stack, then run the web or admin app in gateway mode. Default client mode uses the existing mock API.

The [mobile login guide](apps/mobile/README.md) covers MO-A01 configuration,
session flow, Android/mock setup, navigation slots and its short study guide.

Use Node 24 and pnpm 10.28.2. From the repository root run these commands in order.

```sh
npm install --global pnpm@10.28.2
pnpm install --frozen-lockfile
pnpm check
```

## Current milestone and handoff

Stage A targets 21 December 2026. Stage B targets 4 January 2027 provisionally, correcting the supplied year that predates Stage A. See the tracker for expected dates, actuals, owners and evidence. Each service owns policy storage and enforcement. The admin UI uses owner-specific policy routes through APISIX.

The single DevOps member starts with the [DevOps handoff](gateway/DEVOPS.md). The [gateway learning guide](gateway/README.md) explains routing and local TLS. The four application developers own Dockerfiles, migrations, business tests and GitHub Actions CI.

Run each development command in its own terminal.

| Command | What starts |
| --- | --- |
| `pnpm mock` | Stateless JSON responses from the Stage A OpenAPI examples on loopback port 17880. Try GET /v1/groups and /v1/groups?mockStatus=403. |
| `pnpm web` or `pnpm admin` | Vite on 5173 or 5174. Call relative /v1 routes through the development proxy. |
| `pnpm mobile` | Expo starter. Use an Android emulator or a development device. For local mock calls on an emulator with adb, forward the mock port using `adb reverse tcp:17880 tcp:17880` and use http://127.0.0.1:17880/v1 in the test adapter. |
| `pnpm dev groups` | See [Groups setup and database readiness](services/groups/LOCAL.md) for the local API and tests. Replace groups with another workspace name below. |

The mock returns examples without storing mutations. Use local image fixtures for binary content and the socket contract in the use cases for live messages. Production clients use the APISIX HTTPS/WSS origin. Keep the local proxy and fixture adapters in development builds only.

## Feature ownership

Mohan's [Media guide](services/media/README.md) explains MO-A02 policy/reservations
and MO-A03 private upload/completion, local Swagger review, migrations, quota
tests and remaining integration. The [short study notes](services/media/STUDY.md)
map each increment to its changed files and verification.

| Owner | Entry points | Reviewer |
| --- | --- | --- |
| Nandha | packages/server, scripts, .github, identity 8101, realtime 8104. Lead architecture, CI, gRPC boundaries, Valkey outbox, replay and recovery. | Pavi |
| Pavi | groups 8102, location 8105, group and map features in both clients. | Mohan |
| Mohan | apps/mobile, media 8106, album screens and background location adapter. | Niviya |
| Niviya | notifications 8107, apps/web and apps/admin, web login, policy UI and acceptance. | Nandha |

Implement each service in services/<name>/src/routes.ts and its own domain modules. Add feature screens under apps/<client>/features/<feature>. Agree on navigation slots with the shell owner. Start from packages/fixtures/stage-a.json, docs v2/openapi.json, internal.proto and valkey-events.schema.json. These contracts describe the intended product. The starters expose probes, the client shells and the mock API. Add dependency-aware readiness when adding persistence and providers.

## Review and integration

18 December reviews contract fixtures, 19 December integrates identity/groups/upload, 20 December validates the two-platform candidate and 21 December records regression, timing results and the demo decision. Update the tracker after each review. Have one coordinator merge Excel edits to avoid binary merge conflicts.

Use the issue and PR templates in .github. Each story gets its own branch and an independent review. The CI workflow runs lint, types, contract checks, tests, builds and six Docker image builds on PRs and pushes to main and release. The [release and recovery guide](.github/RELEASE.md) covers promotion, rollback, backups and access revocation. GitHub account handles are needed for CODEOWNERS. Image publication, scans, provider tests and deployment evidence are later integration work.

Build from the root with `docker build -f services/groups/Dockerfile -t circleup-groups .`. Substitute the service folder name for the other five. Each runtime expects read-only key.pem, cert.pem and ca.pem at /run/tls and requires a trusted client certificate. DevOps owns actual certificates, APISIX deployment, networking, storage and hosting. Keep production secrets outside Git.

The revised [docs v2 baseline](docs%20v2/README.md) defines service-owned policies and the 21 December Stage A deadline. Use its Excel tracker for the current plan.

MO-A04: [Image worker run guide](services/media/worker/README.md) and [study notes](services/media/worker/STUDY.md).

MO-A05: [Album, upload and download guide](services/media/album/README.md) and [study notes](services/media/album/STUDY.md).

[Local Location service setup and verification](services/location/README.md)

[Consent-based arrival alerts and current delivery limits](learning/services/location/13-arrival-alerts.md)

[How organization IDs affect location sharing](learning/PA-A05-location-policy.md)

[Group map demo and testing guide](learning/PA-A06-group-maps.md)

[Notifications setup and Swagger](services/notifications/README.md) | [Notifications learning path](learning/notifications/README.md)

[Run the local join and map timing checks](learning/PA-A07-timing.md)


[Browser setup](packages/browser/README.md) | [Browser lessons](learning/browser/README.md)

[Stage A regression matrix](tests/NI-STAGE-A.md)

MO-A06 local implementation: [Android sharing safety and remaining integration](apps/mobile/features/location/README.md). Integration base: release; changes stay on feature branches.

## Integrated release verification and study

Run `pnpm integration:verify` for isolated actual-service, APISIX and browser acceptance (Docker and a browser runtime required). See the [task-by-task learning path](learning/tasks/README.md) for all four owners, actual source excerpts, TypeScript syntax, business logic and current verification limits. Member/gateway web modes share one login across My circles, Live location, Memories and Notifications.

## Persistent local app

Run `pnpm local:up` with Docker Desktop running, then open http://localhost:5175 for member/admin links and local demo codes. Stop with `pnpm local:down`. This local-only launcher uses actual services with explicit demo email/data fixtures. See the [startup lesson](learning/tasks/06-local-runtime.md).
