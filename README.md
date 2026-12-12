# CircleUp · Stage A

This is the local starter for two MVP sprints. The [Excel tracker](docs%20v2/CircleUp%20-%20Stage%20A%20Tracker%20-%20Scheduled.xlsx) is the current source of ownership, estimates and story IDs. Earlier planning documents use the previous split.

## Start locally

Use Node 24 and pnpm 10.28.2. From the repository root run these commands in order.

```sh
npm install --global pnpm@10.28.2
pnpm install --frozen-lockfile
pnpm check
```

## Review and UI preparation

- **Monday, 14 December.** Mohan returns, reviews the project documentation and helps Pavi and Niviya with the mobile UI and wireframes.
- **Wednesday, 16 December.** Pavi and Niviya finish their project walkthroughs, Q&A preparation and UI plans. Include wireframes where possible. Send architecture change drafts to Nandha with the proposal, rationale and affected contracts.
- **Thursday, 17 December.** Nandha returns and reviews the proposals and UI handoff.
- **Friday, 18 December.** Everyone starts their assigned development story, creates their own branch from current main and records it in the Excel tracker.

Use the workbook's **Review and UI** tab for the preparation tasks and **MVP Stories** for implementation. Run each development command in its own terminal.

| Command | What starts |
| --- | --- |
| `pnpm mock` | Stateless JSON responses from the Stage A OpenAPI examples on loopback port 17880. Try GET /v1/groups and /v1/groups?mockStatus=403. |
| `pnpm web` or `pnpm admin` | Vite on 5173 or 5174. Call relative /v1 routes through the development proxy. |
| `pnpm mobile` | Expo starter. Use an Android emulator or a development device. For local mock calls on an emulator with adb, forward the mock port using `adb reverse tcp:17880 tcp:17880` and use http://127.0.0.1:17880/v1 in the test adapter. |
| `pnpm dev groups` | One loopback service with GET /healthz and /readyz. Replace groups with another workspace name below. |

The mock returns examples without storing mutations. Use local image fixtures for binary content and the socket contract in the use cases for live messages. Production clients use the APISIX HTTPS/WSS origin. Keep the local proxy and fixture adapters in development builds only.

## Feature ownership

| Owner | Entry points | Reviewer |
| --- | --- | --- |
| Nandha | packages/server, scripts, .github, identity 8101, realtime 8104. Lead architecture, CI, gRPC boundaries, Valkey outbox, replay and recovery. | Pavi |
| Pavi | groups 8102, location 8105, group and map features in both clients. | Mohan |
| Mohan | apps/mobile, media 8106, album screens and background location adapter. | Niviya |
| Niviya | notifications 8107, rules 8103, apps/web and apps/admin, web login, policy UI and acceptance. | Nandha |

Implement each service in services/<name>/src/routes.ts and its own domain modules. Add feature screens under apps/<client>/features/<feature>. Agree on navigation slots with the shell owner. Start from packages/fixtures/stage-a.json, docs v2/openapi.json, internal.proto and valkey-events.schema.json. These contracts describe the intended product. The starters expose probes, the client shells and the mock API. Add dependency-aware readiness when adding persistence and providers.

## Review and integration

Day 5 covers independent fixture demos. Day 10 integrates Identity, Groups and Rules. Day 15 replaces core mocks. Day 20 demonstrates web and Android, photos, location and a live policy change. Update the tracker after each review. Have one coordinator merge Excel edits to avoid binary merge conflicts.

Use the issue and PR templates in .github. Each story gets its own branch and an independent review. The CI workflow runs lint, types, contract checks, tests, builds and seven Docker image builds on PRs and pushes to main and release. The [release and recovery guide](.github/RELEASE.md) covers promotion, rollback, backups and access revocation. GitHub account handles are needed for CODEOWNERS. Image publication, scans, provider tests and deployment evidence are later integration work.

Build from the root with `docker build -f services/groups/Dockerfile -t circleup-groups .`. Substitute the service folder name for the other six. Each runtime expects read-only key.pem, cert.pem and ca.pem at /run/tls and requires a trusted client certificate. DevOps owns actual certificates, APISIX deployment, networking, storage and hosting. Keep production secrets outside Git.
