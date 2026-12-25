# Mohan: tasks and coding agent prompt

[All team tasks](README.md)

Hi Mohan, here is the plan to finish CircleUp for the demo on 28 December.

**Your area:** expenses first, then the Android app, then the remaining media work and polls.

**Current instructions:** [Nandha's approved demo decisions](approved-demo-decisions.md)
supersede the historical dates and startup assumptions below. On 25 December,
test app/location/calls on two real phones first, then CU-075 and CU-123.
Before 6 pm on 26 December, take CU-060 and then the approved expense stories
only after the higher-priority work is merged. S3/DevOps remain on hold and
the demo uses local storage. Keep Android rows partial until phone tests pass.

**Tonight (23 Dec)**
- CU-050: expenses database and create API, with equal, amount and percentage splits.
- Find two Android phones that can install a test app.

**Next days**
- **24 Dec:** CU-051 (balances and settling up), then CU-119 (expense screens). They should work in the browser by night.
- **25 Dec:** Android app on a real phone (CU-110, CU-112, CU-117). Start CU-054 (expense tests) with CU-050 and finish it before you merge.
- **After your main work is merged:** photo delete (CU-032), folders (CU-078, CU-079), polls (CU-074, CU-075, CU-123).
- **26 Dec:** We test the full journey together. No new features after 6 pm.
- **27 Dec:** Bug fixes only. Code freeze at 1 pm, then two rehearsals.

**How to work**
1. Pull the latest `release` and create your own branch from it.
2. Open your coding agent in the project folder and send: `Read AGENTS.md and "docs v2/team-tasks/mohan.md". Follow the coding agent prompt. Give me a short plan for my first task.` Work on one task at a time, and start a new chat for each task.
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
- Calls are Nandha's work and Events are Niviya's work. Mohan owns the approved
  poll tasks and CU-060; use the decision record for reviewers and boundaries.
- Leave MEDIA-S3-01 and DevOps on hold. The IAM handoff is documented, but AWS
  deployment/acceptance is deferred; the demo uses local storage.

**Security:** never put keys, passwords or tokens in Git, the sheet, the chat or an agent prompt. Keep them in your ignored `.env` files.

---

# Prompt for the coding agent

You are helping Mohan on CircleUp. The development deadline is 27 December 2026 and the demo is on 28 December.

## Start
1. Read `AGENTS.md` first and follow it. If a rule there conflicts with this prompt, tell Mohan.
2. Run `git status`. Preserve existing work; use a separate worktree for a new
   task. Do not discard changes or ask again about work Mohan already authorized.
3. Update from `origin/release` and create a task-specific feature branch. Do not work on `release` or `main`.
4. Use Node 24 and pnpm. Run `pnpm install --frozen-lockfile`.

## Scope
The Expenses foundation (CU-050, CU-051, CU-054, CU-119) and subsequent merged
increments should be extended and verified, not recreated. Follow the approved
delivery order below. Take each new task only when Mohan asks, on its own
feature branch, and retain honest acceptance/evidence status for merged work.

Do not change other features. If you need a change in a shared package, the contract or another service, explain it and ask first.

Apply the explicit approvals in [the decision record](approved-demo-decisions.md)
without asking for the same approval again. CU-075 approves closing and its
live update/event. Its inbox waits for Pavi's member-list RPC. Do not add a
winner-selection endpoint or write Pavi's RPC as part of CU-075.

## Facts to use
- Expenses already runs on 8108, and Events/polls on 8110. Extend existing
  services; do not duplicate them. See `docs v2/03-architecture.md`.
- Services are registered in `packages/service-inventory.json`; gateway routes
  derive from it and the contract. Check existing local, gateway and CI wiring
  when adding an operation rather than creating another service or port.
- Check membership through the Groups gRPC `MembershipService`, as Location and Media do.
- Operations: create and list expenses, balances, create settlement, confirm settlement, and read/change the expenses policy.
- Phone work: host/auth/location code exists. Verify the current native build,
  device-reachable trusted gateway and two physical phones using the mobile
  guides. No phone pass or installable build should be inferred from a bundle
  export or the computer-only local gateway.
- Photo-delete, folder and CU-074 create/vote operations are already contracted
  and merged. Add only the approved CU-075 close operation/event next.
- The API contract is `docs v2/openapi.json`, and stream events are in `docs v2/valkey-events.schema.json`. Follow them. If an operation is missing, propose the contract change and get the team's agreement before coding.

## Order of work
1. Two-phone app, location and call acceptance on 25 December morning.
2. CU-075 closing/live updates, reviewer Niviya; inbox waits for Pavi's RPC.
3. CU-123 web/mobile poll screens, reviewer Pavi.
4. CU-060 user-confirmed event from a unique winner, reviewer Niviya.
5. If the preceding work is merged: APP-US-032, APP-US-035, APP-US-034,
   APP-US-033, in that order, reviewer Nandha. Stop new features at 6 pm on
   26 December. Use the decision record's exact rules and held areas.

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
- Money is stored as whole minor units (paise), never as floating point.
- Every split adds up exactly to the total, with a fixed rule for leftover paise. Group balances always add up to zero.
- A repeated request does not create a second expense or settlement.
- It works through the gateway, not only in mock mode.
- `pnpm check` and the related database tests pass. Report real results, including anything skipped.
- The matching `learning/` guide is updated.

Do not commit, push, merge or open a PR until Mohan approves. PRs go to `release`.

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
