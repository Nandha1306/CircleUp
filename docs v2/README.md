# CircleUp documentation baseline

| Document | What it answers |
| --- | --- |
| [Story evidence](07-story-evidence.md) | For each of the 58 stories: code, automated test, hand test |
| [Rules](08-rules.md) | Each rule, its default and the service that checks it |
| [Decisions](09-decisions.md) | Main choices, reasons and costs |
| [Threats](10-threats.md) | What could go wrong, how we stop it, what is open |

Use the original [public master Tracker](https://docs.google.com/spreadsheets/d/1QQPGrBOUH8EN3gBO4m1HdLQDOyrNzI8y/edit?gid=1457933889#gid=1457933889) for current statuses and yellow MVP scope. The recovered [full-app schedule](CircleUp%20-%20Full%20App%20Plan%20-%2018%20to%2027%20Dec%202026.xlsx), [individual progress](CircleUp%20-%20Team%20and%20Individual%20Progress.xlsx) and [scheduled progress](CircleUp%20-%20Team%20and%20Individual%20Progress%20-%20Scheduled.xlsx) are preserved planning snapshots. They do not replace the public original or establish task acceptance. See the [schedule lesson](../learning/project-tracking/01-estimated-schedule.md).

For the current owner split, daily targets and coding agent prompts (23 to 28 December 2026), use [Team tasks](team-tasks/README.md).

[Nandha's approved demo decisions](team-tasks/approved-demo-decisions.md)
define the current CU-075/123/060 and expense rules, two-phone priority,
reviewers, and the S3/DevOps hold. They supersede conflicting older estimates.

The earlier Stage A estimate was 21 December and the provisional Stage B
estimate was 4 January. The approved current delivery order targets the
28 December 2026 demo; use the decision record rather than those old estimates.

Use [Architecture and Delivery Plan](CircleUp%20-%20Microservices%20Architecture%20and%20Delivery%20Plan.pdf), [Stage A Build Plan](CircleUp%20-%20Stage%20A%20Build%20Plan.pdf), [Stage A Excel tracker](CircleUp%20-%20Stage%20A%20-%20Team%20and%20DevOps.xlsx) and [interactive flows](CircleUp%20-%20Flows.html).

Each feature service stores and enforces its own policies. Use openapi.json for domain policy endpoints, internal.proto for three remaining RPCs and valkey-events.schema.json for source-owned events. README files and machine-readable contracts stay in editable source formats. PDFs provide the review pack.

## Generation and verification

Run python "docs v2/source/revise_plan.py" from the repository root to regenerate text/contracts from the archived baseline, then run the documented PDF and Excel builders in source. The baseline archive preserves prior estimates, central-service designs and task status. Archived files are historical.

Run python "docs v2/source/build_review_pack.py" for PDFs and HTML. Run source/build_tracker.mjs with the bundled Node runtime and @oai/artifact-tool available in source/node_modules for Excel. The builders read source/stage-a-tasks.json. Change those source estimates or task data and rebuild when the team revises the sprint. Keep completed work and actual dates from the live workbook before regenerating, since the builder creates a fresh planning workbook.

Verification completed for OpenAPI structure, all event examples, protobuf compilation, task counts, estimated dates, blank actuals, summary formulas and native filter ranges. PDFs were rendered and inspected for layout. The HTML script parses and lists all active routes. Runtime migration, deployed APIs, actual device performance and the deadline commitment still need the owners' implementation evidence.

Code and gateway setup are undergoing separate changes. This revision updates documentation and contracts only. Owners must remove old runtime calls, implement their domain policy tables and endpoints, run consumer tests and demonstrate the complete journey. Updated documentation does not establish deployed feature completion.

The current Team and DevOps workbook assigns eight operational tasks to
Ishwarya and maps Pavi's #1, Mohan's #2 and Niviya's #3 PRs as partial
increments. Keep those PRs open, bring the updated foundation into each
branch after it reaches main, and record fixes and new CI results. The
single DevOps handoff is in gateway/DEVOPS.md. The earlier workbook is
retained because it was open and locked during the update.
