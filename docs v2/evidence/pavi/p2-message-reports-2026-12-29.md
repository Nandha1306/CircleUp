# Pavi P2 message reporting and removal - 29 December 2026

## Scope and status

Implemented on isolated branch `feat/pavi-message-reports`, worktree
`.worktrees/pavi-message-reports`, based on the authorized pushed plan commit
`fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`. No merge or deployment.

Release remains `c0b961d824e51806f43cf753bbdac114ca105fef`. N1 is not included:
its base is not an ancestor and release lacks `services/groups/src/messages.ts`.
The lead branch is ten commits ahead. No PR is published before N1 merges.

## Implementation and reservations

- **Admin migration 004 only:** `004_message_reports.sql` adds message as an
  existing report target, creates `message_actions`, and includes access receipts
  in the existing audit view. It consumes no other service's migration number.
- **Reported-photo architecture reused:** existing private Admin listener hosts
  `MessageReportService.RecordMessageAccess` alongside the unchanged Media RPC.
  Groups' certificate has its own allowlist. `recordMessageAccess` checks an open
  report and audits access in one SQL statement; failure does not grant access.
- **Groups:** new `message-reports.ts` routes verify the live admin session and
  global reports permission, ask Admin before releasing content, return no-cache
  text without reporter/sender identity, and remove with a mandatory reason.
  Deletion and existing `chat.changed` outbox are one transaction. Missing/already
  removed messages return 204 to an authorized removal request without another
  event. Existing messages with a closed/no open report cannot be read or removed.
- **UI:** shared report transport extracted from `Report.tsx`; web/phone display
  Report only on others' messages with reason and stable retry key. Admin explicitly
  loads audited content, confirms removal, then uses the existing report decision
  route. Existing official styles/components are reused. Authoritative chat
  refresh invalidates older cached pages so moderated content is not retained.
- **Wiring:** OpenAPI routes both message admin paths to Groups 8102; Docker's
  existing server entry points bundle the new code. Staging documents the separate
  allowlist and mTLS settings. Pavi approved the exact local launcher diff after
  reviewing it; authorization is to commit, not start or deploy.

P1/F6 and F4 remain separate branches. Notifications 010 belongs to P1; F4 uses
the existing Groups class flag and needs no migration. No Firebase delivery,
production Arrival Alerts, Teacher Tracking or APK work is part of P2.

## Actual test evidence

| Scenario | Expected and actual | Status |
| --- | --- | --- |
| Missing, forged, member and wrong-grant credentials, both routes | No read/removal/audit. Missing token returns 401; existing admin verifier returns 403 for forged/member/wrong-grant credentials. | PASS |
| Closed reports and unrelated target | No text or removal; 404/denied gate. | PASS |
| Two authorized previews | Both return only id/body/createdAt with no-store; two audit rows; report/audit APIs omit reporter identity. | PASS |
| Successful removal and repeats | Message deleted, one chat.changed event; repeated removal and retry after report resolution return 204; later preview is 404. | PASS |
| Blank reason and unauthorized workload | Reason is refused; a trusted-CA certificate absent from Groups' allowlist is denied; content remains. | PASS |
| Temporary Admin gate outage | 503, no access receipt/text; recovery uses the actual mTLS gate and writes the receipt before returning text. | PASS |
| Web/phone report controls | Own-message action absent; other-message report uses authenticated shared transport; lost-response retry retains key. | PASS, component/SDK simulation |
| Admin report interaction | Preview explicit, reason required, exact message removed and exact report resolved through existing contract. | PASS, component simulation |
| Cached chat moderation refresh | Authoritative refresh drops older cached messages. | PASS, unit regression |
| Existing photo/report regressions | Prior allowlisted photo RPC and report flows still pass. | PASS |
| Real browser rehearsal/physical Android acceptance | Not run; component/SDK simulation is not that evidence. | NOT TESTED |
| Hosted CI and approval | Requires PR publication after N1 merges and independent review. | PENDING |

`tests/message-reports-db.test.ts`: **six distinct scenarios passed across focused
runs**. Tests use actual PostgreSQL migrations, signed JWT verification and
real allowlisted/untrusted mTLS. Identity session availability is a deliberately
synthetic mocked boundary; no real Identity RPC acceptance is claimed. Initial
fixture mistakes (userId instead of accountId, assumed 401 rather than existing
403) were corrected without changing authentication. The affected credential
case was rerun for both read/removal; previously passed cases were not repeated.

`tests/message-report-ui.test.mjs`: **3/3 passed**. `tests/chat-ui.test.ts`:
**5/5 passed**, including the new cache regression. Affected photo/report
regressions: **4/4 passed** (`admin-photo-rpc`, `media-report`, `report-names`).

`pnpm lint`, server/mobile type checks, `pnpm contracts` (**161 paths, 40 event
examples, RPC types**) and `pnpm build` passed. Existing Vite large-chunk warning
remains. Docker-equivalent esbuild bundles and `node --check` for Groups/Admin
and local launcher syntax passed. No Docker image deployment or APK build.

No full-suite repeat was needed. P1's original unrestricted `pnpm check` remains
recorded as **FAILED** (902 passed/12 failed/478 skipped). Its bounded failed-file
retries passed; those are separate runs and do not rewrite the historical result.

## Environment and review handoff

Portable Node v24.24.0, pnpm 10.28.2, existing installed dependencies reused.
Only synthetic accounts, messages, reasons and temporary signing/TLS keys were
used. Database fixture: new RAM-backed `circleup-pavi-p2-test-20261229`, owner label
`circleup.owner=pavi-p2-tests`, Docker-assigned loopback port 64370, no persistent
volume. Groups and Admin each used a random schema and removed it after tests.
No existing environment, database, pending stream or container was used or reset.

Implementation commit: `2f463aa`. Separately reviewed launcher commit: `93ea56f`.
Pavi's explicit approval covered saving that exact diff only, not starting or
deploying it. Cleanup subsequently verified the fixture's exact ID, owner label,
name and absence of persistent volumes, then removed only that fixture. All
**eight** other running container IDs remained running afterwards; no volumes
were removed.

Before deployment: N1 merge, reconcile source/contracts, independent Nandha review,
green hosted checks, apply Admin 004 through the migration runner, provision the
Groups-to-Admin mTLS allowlist/address, then authorize deployment and acceptance.
The audited authority decision is evaluated at the Admin statement, following
the photo pattern; it is not a distributed lock held across the HTTP response.
Audit `message.removal_requested` records authorized intent, not a claim that a
cross-service deletion has already succeeded. Retrying after a failed report
resolution is supported by idempotent removal and the existing decision key.

Local incremental study notes: `learning/groups/README.md` and
`02-message-reports.md`, linked to the separate F4/P1/F6 worktrees. Learning and
temporary scripts/bundles remain ignored and are not force-added.

## Release compatibility, 30 December

N1 merged as PR #163 at `03bbf674a87ddc6caa3ac8bcaad70cb439486fd2`.
Publication branch `feat/pavi-message-reports-release` replays original `2f463aa`,
explicitly approved launcher `93ea56f` and evidence `30482fc`, preserving their
original worktree. Three overlapping UI conflicts were reconciled: N1's web
Dialog/phone Sheet deletion flow, removed/retry states, block follow-up and chosen
report categories remain. Extracted transport calls `reportText(choice, reason)`
rather than losing the selected category. Admin 004 remains the only migration.
The launcher diff has no changes beyond the previously approved wiring.

Actual release checks: **10/10 PASS** (message-report UI, chat cache, report names),
plus **1/1 new category-preservation regression PASS** (three unrelated cases
skipped). Focused lint, root/mobile typecheck and contracts (**161 paths, 40 event
examples, RPC types**) PASS. Backend code and its six database cases are unchanged;
valid existing evidence was retained without repeating the database suite.
Hosted CI and independent review remain required. No environment was started.
