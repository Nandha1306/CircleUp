# Niviya: tasks and coding agent prompt

[All team tasks](README.md)

Hi Niviya, here is the plan to finish CircleUp for the demo on 28 December.

**Your area:** events first, then notifications and admin moderation, plus acceptance testing.

Follow [the approved demo decisions](approved-demo-decisions.md) where these
older allocations differ. Review Mohan's CU-075 and CU-060. You own Events
announcements/reminders/recommended places, Admin users/groups/reports and
CU-107 design/accessibility. Do not start event edit/cancel. Poll inbox
delivery depends on Pavi's member-list RPC; CU-075 first builds closing/live
updates. No email/push is required for poll closing.

**Tonight (23 Dec)**
- CU-058: events database, with create, list and RSVP API.
- Create the free email and Firebase accounts. Keep the keys private.

**Next days**
- **24 Dec:** CU-122 (event screens). They should work in the browser by night.
- **25 Dec:** CU-059 (notify everyone), CU-142 (reminders) and CU-076 (the inbox). Then admin users, groups and reports (CU-083, CU-084, CU-090).
- **26-27 Dec:** Run the acceptance tests and prepare the demo script (CU-092, CU-093, CU-095).
- **After your main work is merged:** the remaining admin pages and recommended places.
- **26 Dec:** We test the full journey together. No new features after 6 pm.
- **27 Dec:** Bug fixes only. Code freeze at 1 pm, then two rehearsals.

**How to work**
1. Pull the latest `release` and create your own branch from it.
2. Open your coding agent in the project folder and send: `Read AGENTS.md and "docs v2/team-tasks/niviya.md". Follow the coding agent prompt. Give me a short plan for my first task.` Work on one task at a time, and start a new chat for each task.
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
- The sheet still shows CU-058, CU-059, CU-122 and CU-142 under Mohan. The architecture document gives events to you. Please confirm that you agree to take them, and we will change the owner in the sheet.

**Security:** never put keys, passwords or tokens in Git, the sheet, the chat or an agent prompt. Keep them in your ignored `.env` files.

---

# Prompt for the coding agent

You are helping Niviya on CircleUp. The development deadline is 27 December 2026 and the demo is on 28 December.

## Start
1. Read `AGENTS.md` first and follow it. If a rule there conflicts with this prompt, tell Niviya.
2. Run `git status`. If there are uncommitted changes, stop and ask. Never discard them.
3. Update from `origin/release` and create `feat/events`. Do not work on `release` or `main`.
4. Use Node 24 and pnpm. Run `pnpm install --frozen-lockfile`.

## Scope
Build the Events service and its web and mobile screens: CU-058, CU-122, CU-059, CU-142. Take CU-076 (inbox) and CU-083, CU-084, CU-090 (admin moderation, port 8111) only when Niviya asks, each on its own branch.

Do not change other features. If you need a change in a shared package, the contract or another service, explain it and ask first.

## Facts to use
- Port 8110 is reserved for Events (`docs v2/03-architecture.md`). The service does not exist yet; use `services/groups` as the pattern.
- To get gateway routes, add the service and its port to `packages/service-inventory.json`. `scripts/gateway/setup.mjs` builds routes from that file and the contract, and it skips this port until you do. Also check the local start script (`scripts/local/`), the gateway compose file and the CI matrix.
- Check membership through the Groups gRPC `MembershipService`, as Location and Media do.
- Operations: create, list and read an event, RSVP, announce, and read/change the events policy. The sheet also asks for edit and cancel, but the contract has no operations for them yet.
- Inbox: Notifications has a working API and delivery logic, but no service publishes `invite.created` or `otp.requested`, so the inbox stays empty.
- Admin: the combined audit page (`apps/admin/features/policies/Editor.tsx:150`) calls `/admin/audit`, which has no backend yet.
- Calling the group from an event needs the Calls service that Nandha is building (`CallControlService.StartEventCall`). Do not build calls here.
- The API contract is `docs v2/openapi.json`, and stream events are in `docs v2/valkey-events.schema.json`. Follow them. If an operation is missing, propose the contract change and get the team's agreement before coding.

## Order of work
1. Database and create/list/read/RSVP API, with tests
2. Service policy endpoints
3. Gateway and local start-up
4. Web screens in a shared package, as `packages/groups-ui` does, so mobile can reuse the logic
5. Announce to the group and reminders
6. Mobile screens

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
- Only current group members can see, create or answer an event. Removed members lose access at once.
- Each member has one RSVP per event, and changing it updates the same answer.
- Times are stored in UTC and shown in the user's time zone.
- A reminder is sent once, even if the worker restarts.
- It works through the gateway, not only in mock mode.
- `pnpm check` and the related database tests pass. Report real results, including anything skipped.
- The matching `learning/` guide is updated.

Do not commit, push, merge or open a PR until Niviya approves. PRs go to `release`.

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
