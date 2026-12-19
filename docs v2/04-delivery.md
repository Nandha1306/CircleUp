# Fixed delivery schedule and Agile working agreement

Stage A deadline is Monday 21 December 2026, 18:00 IST. Stage B deadline is provisionally Monday 4 January 2027, 18:00 IST. The supplied 04-01-2026 predates Stage A, so the January year needs confirmation. The completion time is a proposed checkpoint. Weekend work is included in the accelerated estimate and needs each owner's capacity confirmation on 18 December.

## Stage A sprint, 18–21 December

18 December: review contracts and local policies, assign story branches, run fixture demonstrations by 18:00. 19 December: integrate real signup, group membership, invitation and upload by 18:00. 20 December: connect web/Android, live location, approved media and admin policy edits by 18:00. 21 December: finish regression and timings by 13:00, freeze candidate at 15:00, demonstrate at 17:00 and record the milestone at 18:00.

Use a 15-minute daily stand-up at 09:00 IST and a 17:30 integration review. Raise blockers immediately with owner and next check. Review peer PRs during the same working day. One story per developer stays In progress. Mocks unblock initial feature work, while the final acceptance requires actual integrated behavior. Use To do, In progress, In review, Blocked and Done.

Nandha owns Identity, Realtime, shared transport and CI. Pavi owns Groups and Location. Mohan owns Media, worker and mobile shell. Niviya owns web/admin shells, Notifications, cross-domain policy UI and acceptance. Every feature owner supplies policy storage, endpoints, validation and tests for their own domain.

## Stage B sprint 1, 22–28 December

Nandha builds Calls and push/ringing. Pavi hardens membership revocation and group/realtime reliability. Mohan builds expense allocations, balances and settlement APIs. Niviya builds Events and scoped admin/report flows. Integrate a first complete expense/call/event journey by 28 December. Each domain owner adds its local feature switch and policy audit.

## Stage B sprint 2, 29 December–4 January

Complete settlements, reminder retries, room limits and moderation. Rehearse the full cross-platform demo by 1 January. Gather concurrency, security, call and image evidence by 3 January. On 4 January freeze at 13:00, demonstrate at 17:00 and record the milestone at 18:00. Publish actual evidence and unresolved failures, with accountable owners.

## Git, reviews and recovery

Each contributor creates a feature branch from current main, links a GitHub issue to a tracker ID and opens a PR with tests and UI evidence. Pavi reviews Nandha, Mohan reviews Pavi, Niviya reviews Mohan and Nandha reviews Niviya. The reviewer merges after CI and comments are resolved. Nandha coordinates a peer-approved promotion to release. Current private-plan restrictions require the team to follow manual review safeguards where GitHub cannot enforce them. Keep tested tags and image digests. Use revert PRs and the release recovery guide for rollback.

DevOps supplies TLS, gateway routing, stores, staging/deployment, monitoring and backups. The four developers supply code, migrations, images, CI and acceptance scripts. Confirm the environment owner on 18 December. Missing credentials, inadequate capacity or a failed critical test is raised the same day and remains a visible deadline risk.

Ishwarya is the single DevOps owner. Her dated IS-A01–IS-A08 assignments are
in the Team and DevOps workbook, reviewed by Nandha. Existing PRs #1–#3 remain
open as partial feature increments. Review the updated foundation PR first,
then each author brings current main into their existing branch and resolves
contract, lockfile, Docker and readiness changes. Record new CI and
acceptance evidence before merging. Keep actual dates blank until verified.
