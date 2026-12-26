# Arrival Alerts integration readiness — 26 December 2026

Task: APP-US-024. Status: **Partially implemented; owner dependencies blocked**.
This is readiness testing, not approval to enable production delivery.

## Release and preservation boundary

`origin/release` was fetched on 26 December and remains
`7bac1bcf3f4bd63a0868e0c893dbf076081c17d9` (PR #108).
Work is isolated in `.worktrees/arrival-integration-readiness`, branch
`test/arrival-integration-readiness`. PRs #109–#112 are unchanged by this task.
No implementation was copied from another developer's branch.

The existing acceptance runtime stays on release
`310e856ca311c068ede854cd9c34e0fe782d48e4`, PID `30632`, started
26 December at 12:48:16 local time. Dashboard/member/admin remain at
`http://localhost:25175`, `http://localhost:25173`, `http://localhost:25174`.
The tests reuse the installed portable Node v24.24.0 and existing dependencies;
no runtime, browser, dependency or container image was downloaded.

## Dependency discovery

| Boundary | Verified source state | Owner / result |
|---|---|---|
| Identity `CheckAccountStatus(user_id) -> active` | No method/message in `internal.proto`, and no implementation in `services/identity`; no owner dependency PR among the open PRs (#109–#112 only) | Nandha — **BLOCKED** |
| Notifications production arrival consumer | `stream.ts` subscribes only to `identity.events` and `groups.events`; `consumer.ts` accepts OTP/invite events. `fanoutArrivalEvent` remains a testable helper with no production caller | Niviya — **BLOCKED** |
| Location `CheckArrivalEventCurrent` | Approved service and five-identifier contract exist, backed by `arrivalEventIsCurrent` and method-specific mTLS allowlist | Pavi — available |
| Groups candidate list | `ListEligibleGroupMembers` supports opaque pagination and current active group membership with policy checks and method-specific mTLS allowlist | Pavi — available |
| Per-recipient current membership | `CheckMembership` is separate from the list and has its own fingerprint allowlist | Pavi — available; delivery adapter must call it |
| Production workload credentials | No provisioning or deployment performed during this task | Platform owner — prerequisite remains |

Evidence sources:
[approved boundary](location-next-phase-proposals.md),
[private contract](../internal.proto),
[Location handler](../../services/location/src/arrival-rpc.ts),
[Location durable validation](../../services/location/src/arrival-alert.ts),
[Groups handler](../../services/groups/src/membership.ts),
[Notifications helper](../../services/notifications/src/arrival.ts),
[stream subscriptions](../../services/notifications/src/stream.ts),
[consumer](../../services/notifications/src/consumer.ts).
Absence from release/open PRs does not assert that the owners have no unpublished work.

## Compatibility requirements

| Event / caller input | Private RPC mapping / behavior |
|---|---|
| `location.arrival` v1 `id` | Location `event_id` |
| `data.groupId`, `data.shareId`, `data.alertId` | Location `group_id`, `share_id`, `alert_id` |
| `data.arrivedUserId` | Location `arriving_user_id` |
| Exact durable event/share/alert match | Response is only `{ current: boolean }`; never coordinates or labels |
| Invalid UUID / unapproved workload / database error | `INVALID_ARGUMENT` / `PERMISSION_DENIED` / retryable `UNAVAILABLE` |
| Groups `group_id`, `page_size` 1–200, opaque `page_token` | `user_ids` and `next_page_token`; caller follows pages, deduplicates and excludes arriving user |
| Groups candidate membership | Does **not** establish Identity account activity. Do not substitute membership, JWT claims, a session check or demo data for account status |
| Notifications workload | Must be allowed independently for Location validity, Groups list and Groups membership-check methods |

Location validity includes durable consent, reached state, share stop/expiry and
effective policy. Share-session expiry is not the same as Identity login/session
expiry: the arrival envelope contains no Identity session ID. No new account or
login-session semantics were invented by these tests.

## New test preparation and execution

Only the new readiness tests are run. The previously successful full browser and
existing Arrival Alerts suites are not repeated.

### Actual PostgreSQL and Location mTLS

[`location-arrival-validity-readiness.test.ts`](../../tests/location-arrival-validity-readiness.test.ts)
passed **6/6**, zero skipped, on 26 December at 16:21:55 local time.
The suite loads the real Location migrations and invokes the real handler over
mTLS with disposable certificates and an OS-assigned loopback port. Its callback
is the actual SQL-backed `arrivalEventIsCurrent`, not a validity stub.

| Scenario | Expected / actual | Status |
|---|---|---|
| Durable reference and all five identifier mismatches | Exact match returns true; changing each identifier returns false | **PASS** |
| Withdraw consent after event creation | Durable `revoked_at` causes false | **PASS** |
| Stop share after event creation | Durable `stopped` causes false | **PASS** |
| Expired share session | Past `ends` causes false without waiting for cleanup worker | **PASS** |
| Disable effective Location policy | Previously valid event becomes false | **PASS** |
| Dependency query failure and retry recovery | Temporarily unavailable fixture table causes `UNAVAILABLE`; restoring it makes the next RPC true | **PASS** |

A new database named `arrival_readiness_91be1869c76047369d39fa4c7df3ffc8`
was created on the existing isolated PostgreSQL port 55434 and removed after
connections closed. Service/acceptance databases were not migrated or cleared.
Table renaming occurred only inside that disposable database; the database server
and existing containers were never stopped. Local runner/result evidence lives
under ignored `.tmp/arrival-readiness/`. No credentials are included here.

To run the database suite independently, first provision an empty disposable
database named `arrival_readiness_` plus 32 lowercase hexadecimal characters.
Set `ARRIVAL_READINESS_DATABASE_URL` privately to its URL, then run:

```text
node node_modules/vitest/vitest.mjs run tests/location-arrival-validity-readiness.test.ts
```

The suite rejects other database names before migration, and skips when the URL
is absent. Its caller owns disposal of the newly provisioned database. Never
point it at an existing service/acceptance database. Use the installed portable
Node executable when `node` on PATH is older than v24.

### Cross-boundary adapter preparation

[`arrival-integration-readiness.test.ts`](../../tests/arrival-integration-readiness.test.ts)
connects the existing Notifications fanout helper and Groups list client to the
real Groups and Location mTLS handlers. Groups rows, account activity, inbox
uniqueness and Location validity in this file are **synthetic adapters**.
This does not prove live Identity activity checks, actual SQL inbox uniqueness,
Valkey acknowledgement/reclaim or a production delivery consumer.

Run independently with:

```text
node node_modules/vitest/vitest.mjs run tests/arrival-integration-readiness.test.ts
```

The file passed **2/2**, zero skipped. Its first test exercises multiple transitions with an empty inbox fixture between eligibility cases; its second checks workload denial at both real RPC boundaries.

| Scenario | Expected / actual | Status and limit |
|---|---|---|
| Active arriving member and active recipients | Both recipients inserted; arriving member excluded | **PASS ? account/inbox fixtures** |
| Inactive recipient | Only the other active recipient is inserted | **PASS ? account fixture; live Identity BLOCKED** |
| Inactive arriving account | No inbox adapter call | **PASS ? account fixture; live Identity BLOCKED** |
| Membership loss after candidate listing | Removed recipient is not inserted | **PASS ? membership fixture recheck** |
| Invalid Location state before fanout | No inbox adapter call | **PASS ? validity fixture; durable revocation/expiry covered separately above** |
| Same-CA unapproved workloads | Both RPCs return PERMISSION_DENIED before querying fixtures | **PASS ? real mTLS authorization** |
| Groups failure, retry exhaustion and redelivery | Three failed attempts abort without insertion; later delivery succeeds | **PASS ? real RPC, synthetic query outage** |
| Location outage and redelivery | UNAVAILABLE aborts without insertion; later delivery succeeds | **PASS ? real RPC, synthetic callback outage** |
| Partial insertion and repeat delivery | Failed delivery recovers; repeated event creates no additional fixture entries | **PASS ? in-memory unique-key fixture; real SQL proof below** |

### Actual inbox SQL uniqueness and preferences

[`arrival-inbox-readiness.test.ts`](../../tests/arrival-inbox-readiness.test.ts)
passed **3/3**, zero skipped, at 16:27:25 local time. It loads the existing
Notifications foundation and event-recipient-index migrations in another new
disposable database and calls the existing `insertArrivalInboxNotification`.
Only its pool provider is injected; the actual SQL and unique index execute.
No Notifications implementation was changed.

| Scenario | Expected / actual | Status |
|---|---|---|
| Eight concurrent duplicate inserts | Exactly one successful insert and one actual `(event_id,user_id)` inbox row, with metadata-only generic notification copy | **PASS ? actual PostgreSQL** |
| Partial fanout failure then redelivery | First committed row remains; retry inserts the second recipient only; third replay inserts zero; exactly two actual rows remain | **PASS ? actual PostgreSQL; eligibility and pre-insert failure fixtures** |
| Muted group after stale adapter precheck | Insert SQL reads current preferences and creates no row despite the adapter returning unmuted | **PASS ? actual PostgreSQL** |

Run this suite with the same disposable-database procedure and
`ARRIVAL_READINESS_DATABASE_URL` naming guard described above, selecting
`tests/arrival-inbox-readiness.test.ts`. The caller must remove only its newly
created fixture database after pool shutdown. The actual run's second database
was removed successfully. Neither suite connects an arrival stream consumer.

Combined new execution: **11 tests passed across three files, zero failed and
zero skipped**. Existing successful test files were not rerun.

### Preservation verification

Read-only comparison after testing confirmed all **24** existing containers have
unchanged start times and states, all **10** existing volumes remain, and mounts
match the original baseline. PID30632 retains its original start time. All 19
previously snapshotted dirty files in the original acceptance worktree retain
their exact byte hashes. No PR #109?#112 branch, container or volume was changed.
The tests and documentation are isolated on `test/arrival-integration-readiness`
for a focused draft PR targeting `release`; the existing review PRs are separate.

## Owner handoff and next actionable task

1. **Nandha:** publish the approved `CheckAccountStatus` proto and implementation,
   authorization configuration, active/inactive semantics and outage behavior.
   Supply synthetic positive/negative fixtures. Pavi must not implement this RPC.
2. **Niviya:** provide the arrival consumer and adapters for Location validity,
   current Groups membership and Identity account status. Recheck arriving member
   and recipient immediately before each insert, exclude sender, apply mute in
   the insert and deduplicate `(event_id,user_id)`. Invalid events may be terminal;
   dependency failures and failed/partial inserts must remain retryable.
3. **Pavi, after those dependencies exist:** replace the labelled account and
   delivery fixtures with the owners' real interfaces in a disposable integration
   environment, and verify active/inactive users, membership loss, revoked consent,
   share expiry, workload denial, partial-failure recovery and duplicate stream
   delivery against actual inbox rows. Keep production delivery disabled.

No confirmed missing production functionality was found within Pavi's Location
or Groups scope. Changes in this task are tests and matching documentation only.
Teacher Tracking and Android compilation were not attempted. Physical devices,
native GPS, production certificates and production delivery are not certified.


## Final verification and tracker handoff

Root `tsc --noEmit`, ESLint on the three new test files, and `git diff --check`
passed. The cross-boundary file's final **2/2** run started at 16:31:30 local
time after separate consent-withdrawal/share-expiry assertions were added; the
nine successful SQL tests were not repeated. The IP-address Groups test target
emits Node's DEP0123 server-name deprecation warning; certificate verification
was not disabled and both tests passed. This is a synthetic target configuration,
not a production deployment or a change to another owner's client.

[Sanitized machine-readable evidence](evidence/pavi-arrival-readiness-2026-12-26.json)
records exact source release, per-file counts, disposable database disposal,
fixture boundaries, verification and the final container/volume comparison.
The seven readiness test/documentation/evidence files are published together on
`test/arrival-integration-readiness` for draft review against `release`. This PR
is separate from #109?#112 and does not change their branches.

```text
Task ID: APP-US-024
G Status: Partially implemented
J Blocker: Nandha CheckAccountStatus contract/implementation; Niviya production arrival consumer/adapters; production workload provisioning.
O Completed work: Audited release 7bac1bc; prepared and passed 11 new readiness tests; verified Location durable validity, real mTLS boundaries and inbox SQL deduplication/preferences; preserved the running environment.
P Remaining work: Replace synthetic account/eligibility adapters with owner integrations; test actual stream acknowledgement/recovery and end-to-end inbox delivery before enabling production.
Q Evidence: 26 Dec 2026, release 7bac1bcf3f4bd63a0868e0c893dbf076081c17d9; 6 Location SQL + 3 inbox SQL + 2 cross-boundary tests passed; root typecheck and focused lint passed.
```
