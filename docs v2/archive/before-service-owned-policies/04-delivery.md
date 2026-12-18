# 4. Agile delivery and team ownership

## Start in the first two working days

Niviya leads brief review and records open acceptance decisions. All four review use cases and split the backlog into stories that fit within a few days. Review the OpenAPI and protobuf files before implementing endpoints. Publish one starter fixture per dependency and check it against the contract. Pin every fixture to the contract revision it represents. The owner and one consumer review changes before a fixture is replaced.

| Owner | First independent feature PR | Next slices and reviewer |
| --- | --- | --- |
| Nandha | `ID-01` email OTP and session routes with a fake email adapter, fake clock and seeded global age rules. | `ID-02` refresh/revoke and admin MFA, `NOT-01` delivery/inbox, `CAL-01` calls against a fake SFU then real provider. Pavi reviews. |
| Pavi | `GRP-01` create group and invite, using signed fixture users and seeded policy. | `GRP-02` joins and owner changes, `RT-01` sockets, `LOC-01` shares and pins. Mohan reviews. |
| Mohan | `EXP-01` minor-unit split engine and ledger seed tests using fixture members. | `MED-01` photos through local object-storage adapter, `EXP-02` balances and settlements, mobile shell. Niviya reviews. |
| Niviya | `RUL-01` scoped rule catalog, effective-policy resolver and admin form using mock admin claims. | `ADM-01` report and audit flows, `EVT-01` event and RSVPs, `EVT-02` reminder/announce, web and admin shells. Nandha reviews. |

Feature owners handle backend through the related web and mobile screens, domain migrations, tests, contract changes and review evidence. Shell owners offer feature slots through agreed props and shared tokens. Use [the v1 workbook](../docs/CircleUp%20-%20Tasks.xlsx) to recover detail such as screen states, then track new issues against these v2 feature IDs.

| Dependency | Start against | Integrate |
| --- | --- | --- |
| All services need auth and policy | Local test JWT with seeded identities/roles and a fake gRPC policy service. Keep fake keys and bypasses test-only. | S1 end. Verify real tokens, role isolation, service mTLS and rule versions. |
| Group features need membership | Mock `CheckMembership` with owner/member/nonmember/removed/forming fixtures. Groups can use a fake Identity eligibility response. | Early S2. Replace with real RPCs and run race/authorization tests. |
| Photos need object storage and worker | Private integration bucket fixture or local emulator, predictable event replay and worker stub. | S2. Observe browser upload, worker processing, quota restoration and gateway-only downloads. |
| Notifications and realtime need domain events | Replay small provider-owned fixtures. Include same-ID redelivery, revocation and out-of-order aggregate revisions. | S2 and every new feature integration. |
| Event calls need Calls | Fake `StartEventCall` success, timeout and feature-off responses. Events and Calls build independently. | S4. Verify reportable failure and repeated request deduplication. |
| Hosting, SMS, providers or external accounts | Use adapter fakes and local integration where supported. Track each external owner and end-to-end evidence in the issue. | Confirm environments at S2 and provider coverage at S4. |

When a dependency is missing, link the blocking issue and open a small contract/fixture PR. Continue the independent slice or next issue while its owner resolves the integration gap. Bring unresolved conflicts to the next stand-up and use the planned integration slot for contract changes that need multiple consumers.

## Sprint plan

Use six two-week sprints, with planning, a short daily stand-up, weekly backlog refinement, demo and retrospective. Validate capacity against the four members' availability. Keep one active implementation story per member and review peers' PRs within one working day. Track Ready, In Progress, In Review, Blocked and Done in GitHub Projects. Keep acceptance evidence and scope decisions on the linked issue.

| Sprint | Nandha | Pavi | Mohan | Niviya | Demo or gate |
| --- | --- | --- | --- | --- | --- |
| S1, weeks 1–2 | OTP/session, starter CI | Group and invite | Expense engine, mobile shell | Rules, web/admin shells | Reviewed requirements, contract v1, mocked feature demos, real auth/group/rules integration |
| S2, weeks 3–4 | Admin MFA, email delivery | Join/leave/transfer, live location, sockets | Photos and album | Admin rules publish and acceptance | MVP on web/mobile, rule change active, group/location/photo journey |
| S3, weeks 5–6 | Call control and provider adapter | Membership revocation and reconnect | Expense API and balances | Event and RSVP | Working expense, call and event slices against real or staged adapters |
| S4, weeks 7–8 | Room constraints and ringing | Group and location edge cases | Settlement confirmation, mobile integration | Reminder/announce and moderation | Full journey on an integrated environment |
| S5, weeks 9–10 | Auth, room and supply-chain tests | Reconnect and location load tests | Ledger, media and device proofs | Scoped admin, UAT and audit | Release candidate, missing evidence tracked |
| S6, weeks 11–12 | Call/load evidence | Group/realtime evidence | Image/ledger evidence | Traceability and demo sign-off | Full load/security results, DevOps handoff and deployed two-person demo |

Track the earlier plan's account deletion/export, custom albums, and scheduled policy changes as separate backlog items. They require additional contracts and a retention review. Nandha owns account lifecycle, with each service owner responsible for its export or post-deletion data. Mohan owns custom albums and Niviya owns scheduled policy changes. The brief's shared album and immediately editable scoped rules are included in the core sprints.

## Git, GitHub and Actions

Nandha owns the first CI/ruleset PR and Pavi reviews it. Afterward, each service owner adds tests and workflow coverage for their own feature, with peer review. Use the repository checkout and actual GitHub owner/team names for CODEOWNERS when available.

1. Create a GitHub issue with its requirement/use case, one owner, acceptance checks, dependency fixture and planned sprint.
2. Branch from current `main`, for example `feat/grp-01-create-group`. Commit coherent changes and push the branch. Open a draft PR early.
3. In the PR, write `Closes #<issue-number>` and include scope, tests, contract and migration impact, and screenshots for UI changes. Ask the assigned peer and affected consumers to review.
4. Require PRs, one non-author approval, passing `CI / gate` and resolved threads on `main`. Dismiss stale approvals for material changes through the repository ruleset. Use CODEOWNERS for service and shared contract paths. Contract owners and affected consumers review cross-service changes. Squash merge through GitHub and delete the branch.
5. Do an integration smoke test and attach the result to the issue. Mark Done when both automated evidence and story acceptance are complete.

### CI job contract

| Trigger | Application team's GitHub Actions work |
| --- | --- |
| Every PR and push to `main` | Run a workflow with a stable required gate name. Install from the frozen lockfile. Lint and type-check, lint OpenAPI/protobuf, check breaking contract changes against base and run impacted unit/contract/integration tests. Report skipped jobs explicitly. Shared code, contracts, lockfile or unclear diff trigger all relevant checks. |
| Container changes | Build affected images, verify service health in CI, scan for actionable high/critical vulnerabilities and attach scan and SBOM evidence. Use DB and Valkey test containers for boundary checks. |
| After merging to `main` | Run integration smoke and publish versioned artifacts/images only after a green build when registry permissions are configured. Record image digest and migration notes for the DevOps handoff. |

Pin Actions dependencies to reviewed commit SHAs, grant read-only default permissions and restrict package writes to publishing jobs. Keep PR validation free of environment secrets. The final gate evaluates dependency results even on failure, including cancellation or a missing required result. Trigger the workflow for all PRs and apply path selection within jobs. [GitHub Actions workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) · [GitHub status checks](https://docs.github.com/en/pull-requests/reference/status-checks)

Definition of done includes acceptance tests, negative paths, green checks, peer approval, compatibility notes where needed and evidence linked to the issue. Demonstrate features on web and mobile when applicable.

## DevOps handoff

| Application team owns | DevOps team or assigned student owns |
| --- | --- |
| Service Dockerfiles and reproducible image builds, migrations, seed/fixture scripts, `/healthz` and `/readyz` semantics, API/proto/event contracts, structured telemetry, GitHub Actions CI and image artifacts. | Provisioning, deployment and rollback automation, DNS, ingress and APISIX route application, network policy, CA and certificate rotation, secrets, storage, database/Valkey topology, LiveKit/TURN capacity and ports. |
| Load scenarios, application/security test scripts, release notes, domain health expectations and acceptance evidence. | Test/staging/prod environments, dashboards and alerts, backup and restore execution, SLO monitoring, runbooks and infrastructure incident response. |

At the S1 handoff give DevOps the route and port matrix, required secrets and expected environment variables, service TLS identities and proposed dependencies. At each deployable increment give them the immutable image digest, migration order, probe paths, expected dependencies and smoke tests. By S6 record deployed URLs, tested rollback, measured restore RTO/RPO, dashboards/runbook links and cloud/provider capacity for the acceptance workload. Use the older hosting ideas as reference material for the DevOps assignee.
