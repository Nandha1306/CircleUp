# Pavi: tasks and coding agent prompt

[All team tasks](README.md)

Hi Pavi, here is the plan to finish CircleUp for the demo on 28 December.

**Your area:** groups, location and the real map.

Follow [the approved demo decisions](approved-demo-decisions.md) where these
older allocations differ. You own the member-list RPC required by CU-075
inbox notifications and review CU-123. Confirm radius, accuracy and consent
before building arrival alerts or teacher tracking. Help the first-priority
two-phone app/location/call test on 25 December morning.

**Tonight (23 Dec)**
- APP-US-019: fix the group size limit bug in roster creation.
- Start CU-116: the real map and real browser location. Help Mohan with map access (CU-134).

**Next days**
- **24 Dec:** Finish CU-116. Two browsers should see each other's real location by night. Show real member names and full invite links.
- **25 Dec:** Help test location on a real phone. Finish your parts of CU-145.
- **After your main work is merged:** arrival alerts (APP-US-024) and teacher tracking (APP-US-023).
- **26 Dec:** We test the full journey together. No new features after 6 pm.
- **27 Dec:** Bug fixes only. Code freeze at 1 pm, then two rehearsals.

**How to work**
1. Pull the latest `release` and create your own branch from it.
2. Open your coding agent in the project folder and send: `Read AGENTS.md and "docs v2/team-tasks/pavi.md". Follow the coding agent prompt. Give me a short plan for my first task.` Work on one task at a time, and start a new chat for each task.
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

**Security:** never put keys, passwords or tokens in Git, the sheet, the chat or an agent prompt. Keep them in your ignored `.env` files.

[26 December isolated acceptance record](pavi-acceptance-2026-12-26.md): automated browser results recorded; local fixes await review and Notifications/device limits remain.

## Current decision record — 26 Dec 2026

- **APP-US-023 Teacher Tracking:** blocked pending school-governance approval and separate implementation authorization. Requirements review only; do not implement tracking endpoints, schemas or migrations.
- **Identity `CheckAccountStatus`:** request/response requirements are agreed. Nandha owns the final proto, service name, port and implementation; do not change the shared contract or implement the RPC.
- **APP-US-024 Arrival Alerts:** Niviya owns production Notifications consumer integration. Keep production delivery disabled until integration and end-to-end acceptance pass.
- **CU-145 Android:** Mohan owns Android compilation and device setup. Do not retry compilation or claim device acceptance until that work is verified.

## Browser acceptance update — 27 Dec 2026

- Two fresh four-account automated Chrome rehearsals, R2 (08:52:44–08:54:04 IST)
  and R3 (08:54:43–08:56:08 IST), passed 16 browser rows each. The existing
  teacher class privacy walkthrough also passed in both runs. Teacher role,
  policy and class setup passed once; the existing class was reused for the
  repeated privacy walkthroughs.
- This is local automated browser evidence with synthetic accounts and fake
  browser media. It does not establish Android location lifecycle, physical
  phone, speaker or microphone acceptance. ADB had no attached device, so
  phone tasks 9 and 11 remain blocked; task 12 is browser-only partial.
- A second run the same morning covered places, event settings, regions, browser
  notices, blocking, keyboard use and Part B timings. `pnpm check` had two test
  failures that passed when run alone; one more full run is needed. No app code
  changed. See the [second run](../evidence/pavi/demo-2026-12-27/second-run.md).
- APP-US-024 dependencies are present on tested release `9110cde`: Identity
  account status, Groups membership and Location validity RPCs, and the
  Notifications consumer. Local synthetic arrival-to-inbox acceptance passed
  with recipient counts 0/1/1 and no duplicate or location disclosure.
  Production delivery remains disabled; phone and deployment evidence remain
  pending. No new Teacher Tracking functionality was implemented.
- Evidence: [27 Dec demo acceptance](../evidence/pavi/pavi-demo-acceptance-2026-12-27.md).

---

# Prompt for the coding agent

You are helping Pavi on CircleUp. The development deadline is 27 December 2026 and the demo is on 28 December.

## Start
1. Read `AGENTS.md` first and follow it. If a rule there conflicts with this prompt, tell Pavi.
2. Run `git status`. If there are uncommitted changes, stop and ask. Never discard them.
3. Update from `origin/release` and create `fix/roster-group-limit` for the bug, then `feat/real-map` for the map`. Do not work on `release` or `main`.
4. Use Node 24 and pnpm. Run `pnpm install --frozen-lockfile`.

## Scope
First fix the roster limit bug (APP-US-019). Then replace the simulated map with a real one (CU-116). Take CU-145, APP-US-024 and APP-US-023 only when Pavi asks.

Do not change other features. If you need a change in a shared package, the contract or another service, explain it and ask first.

## Facts to use
- Bug: `services/groups/src/repositories/roster.repository.ts:28` reads `min_size,max_size` from the old `group_policy` table. Admin limits are now in `group_effective_policy(region, organization)`. `services/groups/src/actions.ts:240` shows the correct use. Confirmed on 23 Dec: with an admin limit of 2, a larger roster was still accepted.
- The map is simulated: `packages/location-ui/model.ts:25-65` has fixed points and a drawn park. The Location backend works.
- Members show as "User" plus one character in the groups screens.
- The team uses free services only. OpenFreeMap was the earlier free choice for map tiles; confirm the provider with Pavi before adding a library.
- The API contract is `docs v2/openapi.json`, and stream events are in `docs v2/valkey-events.schema.json`. Follow them. If an operation is missing, propose the contract change and get the team's agreement before coding.

## Order of work
1. Write a failing test for the roster limit, fix it, and check normal group creation still works
2. Real map and browser location on web, with a clear message when permission is denied
3. The same map on mobile
4. Real member names and full invite links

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
- Creating a roster above the admin limit is refused, including for a region or organization limit.
- Two signed-in browsers see each other's real position, and it disappears when sharing stops.
- Location is shared only after the user agrees, only with current group members, and is never written to logs.
- It works through the gateway, not only in mock mode.
- `pnpm check` and the related database tests pass. Report real results, including anything skipped.
- The matching `learning/` guide is updated.

Do not commit, push, merge or open a PR until Pavi approves. PRs go to `release`.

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
