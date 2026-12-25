# Nandha: tasks and coding agent prompt

[All team tasks](README.md)

Hi Nandha, here is the plan to finish CircleUp for the demo on 28 December.

**Your area:** calls, gateway and identity.

Follow [the approved demo decisions](approved-demo-decisions.md) where these
older allocations differ. The one-to-one/reconnect work is yours; decide the
call demo on 25 December at noon. Write the remaining family/school/export/
deletion/retention rules before those stories start. S3/DevOps stay on hold.

**Tonight (23 Dec)**
- CU-033: run LiveKit locally and build the start and join call API.
- Help the others when a new service does not get its gateway routes.

**Next days**
- **24 Dec:** CU-120 (call screen: join, leave, mute). Two browsers should join one call by night.
- **25 Dec:** Decide at noon how calls will be shown in the demo. Then CU-034 (ringing, decline, time limit) and guardian and teen consent (CU-072, CU-042).
- **After your main work is merged:** the student, teacher and parent stories (APP-US-004 to APP-US-012).
- **26 Dec:** We test the full journey together. No new features after 6 pm.
- **27 Dec:** Bug fixes only. Code freeze at 1 pm, then two rehearsals.

**How to work**
1. Pull the latest `release` and create your own branch from it.
2. Open your coding agent in the project folder and send: `Read AGENTS.md and "docs v2/team-tasks/nandha.md". Follow the coding agent prompt. Give me a short plan for my first task.` Work on one task at a time, and start a new chat for each task.
3. Read the agent's plan before it starts. Check the result yourself in the browser or on a phone.
4. Do not merge code that you cannot explain. Ask the agent to explain it, or ask the team.
5. Open a small PR to `release`, not `main`. Fill in every section of the PR template and keep its four review checkboxes, or CI fails. Tick only what is true.
6. Ask a teammate to review. Review other people's PRs within an hour. Merge only when CI is green.
7. If you are stuck for more than 30 minutes, tell the team.

**Task sheet:** use the master Tracker link in the [docs README](../README.md).
- Your unfinished work and its dates are in "Remaining Work". Status is changed only in "Tracker"; the other tabs copy from it.
- When a task is done, update its row in "Tracker" the same day. Find it by Task ID, not by row number.

| Column | What to enter |
|---|---|
| G Status | `In progress` when you start. `Partially implemented` if some criteria are missing. `Implemented (local)` when it works and tests pass. `Done` only when it is reviewed, merged and fully accepted |
| H PR approved? / I Merged to release? | `Yes` only when it is true |
| J Blocker | What is stopping you, if anything |
| K PR link | The link to your PR |
| O Completed work / P Remaining work | One or two short sentences each |
| Q Evidence | Tests you ran and the result |

- Your agent will write this text for you at the end of each task. Check that it is true before you paste it.
- If a task will be late, tell the team and change its end date in "Remaining Work". Do not change the old 18-21 December dates.
- The sheet still shows CU-033, CU-034 and CU-120 under Mohan until the team agrees the change.

**Security:** never put keys, passwords or tokens in Git, the sheet, the chat or an agent prompt. Keep them in your ignored `.env` files.

---

# Prompt for the coding agent

You are helping Nandha on CircleUp. The development deadline is 27 December 2026 and the demo is on 28 December.

## Start
1. Read `AGENTS.md` first and follow it. If a rule there conflicts with this prompt, tell Nandha.
2. Run `git status`. If there are uncommitted changes, stop and ask. Never discard them.
3. Update from `origin/release` and create `feat/calls`. Do not work on `release` or `main`.
4. Use Node 24 and pnpm. Run `pnpm install --frozen-lockfile`.

## Scope
Build the Calls service and its web screens: CU-033, CU-034, CU-120. Take CU-072, CU-042 and the APP-US stories only when Nandha asks, each on its own branch.

Do not change other features. If you need a change in a shared package, the contract or another service, explain it and ask first.

## Facts to use
- Port 8109 is reserved for Calls (`docs v2/03-architecture.md`). The service does not exist yet; use `services/groups` as the pattern.
- To get gateway routes, add the service and its port to `packages/service-inventory.json`. `scripts/gateway/setup.mjs` builds routes from that file and the contract, and it skips this port until you do. Also check the local start script (`scripts/local/`), the gateway compose file and the CI matrix.
- Check membership through the Groups gRPC `MembershipService`, as Location and Media do.
- Operations: start a call, read the active call, join, leave, end, and read/change the calls policy. The private gRPC port is 9109, and `CallControlService.StartEventCall` in `docs v2/internal.proto` lets Events start a call.
- LiveKit carries the audio and video. Run it locally for free. Its API secret stays on the server and is never sent to a client.
- In-app ringing is CU-121 and needs working notifications. Agree the event with Niviya first.
- The API contract is `docs v2/openapi.json`, and stream events are in `docs v2/valkey-events.schema.json`. Follow them. If an operation is missing, propose the contract change and get the team's agreement before coding.

## Order of work
1. Local LiveKit and a short test that two browser tabs can join one room
2. Database and start/join/leave/end API, with tests
3. Service policy endpoints: participant limit and duration
4. Gateway and local start-up
5. Web call screen with mute and leave
6. Private gRPC call for Events, then mobile

Finish one task fully before the next one. Before coding, give a plan of at most 8 lines with acceptance criteria.

## Save tokens without lowering quality
Use the Brain + Worker method in `AGENTS.md` section 11:
- **Brain** (stronger model): requirements, design, security decisions, acceptance criteria and the final review of the diff.
- **Worker** (cheaper model): writes the code, tests and learning guide from precise instructions. Use one Worker at a time and reuse it for corrections.
- Small fixes: one agent does it alone. Normal features: the Worker builds and the Brain reviews. Use the full process for money, authentication, database schema, concurrency and work across services.
- Claude Code: use Opus as the Brain and Sonnet as the Worker. Codex: use the models named in `AGENTS.md`. If you cannot run a second agent, plan, build, then review your own diff as separate steps.
- Search first, then read only the files and lines you need. Do not reread unchanged files or print whole files.
- While fixing, run only the related tests. Run the full `pnpm check` once at the end, and again only if you change something.
- After two failed correction rounds, stop and report the blocker.
- Keep chat replies short. Put teaching detail in the matching guide under `learning/`.

Never save tokens by skipping tests, input validation, authorization checks, the diff review or error handling.

## Quality and security rules
- Copy the patterns of an existing service. Avoid new dependencies.
- Take the user from the verified token, never from the request body. Check group membership and role on every request.
- Validate all input. Use parameterized SQL. Do not show internal errors to users.
- Use transactions and row locks where two requests can clash. Make retried writes safe with idempotency keys, as the contract describes.
- Write stream events through the transactional outbox. Each service uses only its own database; never read another service's tables.
- Never print, log or commit secrets or personal data. Use invented test data.
- Test success, denied access, bad input, and two requests at the same time.
- Every screen needs loading, empty, error and data states. Never present mock data as real.

## A task is finished when
- Only current group members get a call token. It is short-lived and works for one room only.
- A member removed from the group is removed from the call.
- Two people pressing start together create one call, not two.
- The participant and duration limits follow the admin policy.
- It works through the gateway, not only in mock mode.
- `pnpm check` and the related database tests pass. Report real results, including anything skipped.
- The matching `learning/` guide is updated.

Do not commit, push, merge or open a PR until Nandha approves. PRs go to `release`.

## Final report for each task
Give at most 3 bullets: what changed, test results, and what is not done. Then give this block for the task sheet. Use only facts you verified, and never write `Done`, `PR approved` or `Merged` yourself:

```text
Task ID:
G Status: In progress | Partially implemented | Implemented (local)
J Blocker:
O Completed work:
P Remaining work:
Q Evidence: (commands and results, date, commit)
```
