# Pavi: isolated Groups and Location acceptance, 26 December 2026

[Team tasks](README.md) | [Pavi](pavi.md) | [Runtime lesson](../../learning/tasks/06-local-runtime.md)

## Candidate and boundaries

- Tested release base and running checkout HEAD: `310e856ca311c068ede854cd9c34e0fe782d48e4`.
- Tested/running branch: `docs/pavi-decisions-acceptance`; checkout: `.worktrees/pavi-decisions-acceptance`.
- The original running checkout retains its uncommitted launcher changes; review delivery uses separate branches and worktrees. During browser acceptance there were no pushes or merges. Review publication uses separate branches; no existing container, volume, stash or worktree is removed or reset.
- Pavi reports PRs #97, #100, #102 and Events #95/#78/#65 merged, with previous automated acceptance at 192 passed / 18 skipped. These results were not rerun or independently reverified in this session.
- Production Arrival Alerts delivery remains unconnected. Identity account-status RPC belongs to Nandha, Notifications integration to Niviya, Android compilation to Mohan. Teacher Tracking remains blocked pending governance approval.

## Local modifications

The inherited patch was incomplete: `app.mts` still used fixed Redis connections, service/browser ports, web origins and ready URLs, and did not record its project/ports. Completed that wiring using `runtime-config.ts`; retained the default project/port profile. `compose.yaml` now supports configurable published ports, generated LiveKit configuration, project-scoped PostgreSQL storage and checkout ownership labels. LiveKit media target ports and webhook configuration follow the profile.

`gateway.ts` labels newly created gateways. `cleanup.mjs` and `stop.mjs` validate runtime identity, checkout ownership and project selection before stopping exact inspected IDs; no volume or network deletion is performed. Records without new ownership metadata fail closed rather than guessing a legacy shared project. The runtime record is written before provisioning and updated when the gateway starts, so failed startup cleanup remains possible. The dashboard displays configured member/admin links.

Tests cover profile defaults/validation, dashboard links/access boundaries and cleanup target selection/rejection, including another project's containers and a failed startup before gateway creation. The matching runtime lesson was updated. The original checkout's two reportedly misplaced files (`scripts/local/runtime-config.ts` and `tests/local-runtime-config.test.ts`) were absent when inspected. Original-checkout mobile changes were preserved.

## Environment and actual verification

- Windows, Docker Desktop Linux engine already running. Reused portable Node **v24.24.0** from `.worktrees/real-map/.tmp/tools/node24/node-v24.24.0-win-x64`; package manifest pins pnpm **10.28.2**. No runtime or dependency download was needed. Tests were invoked directly through Node and installed package entrypoints.
- Compose project: `circleup-pavi-acceptance-20261226`; offset: `20000`.
- PostgreSQL volume: `circleup-pavi-acceptance-20261226_local-postgres`, separate from all older volumes.
- `LOCAL_APP_READY` observed. Launcher PID at startup: `30632`. Runtime identity and mapping: ignored `.tmp/local-app/runtime.json`.
- Existing baseline: **24 containers** (including stopped containers) still exist with identical start times and states; **10 existing volumes** remain present. Mount inventory compared successfully after normalizing the non-ASCII characters lost in the initial PowerShell capture; that capture cannot prove a byte-for-byte Unicode source-path comparison. This is lifecycle/isolation evidence, not a database content checksum.
- Dashboard/member/admin returned **HTTP 200**. An unauthenticated member `/v1/groups` request through Vite and the gateway returned **401**, confirming the proxy route responds with authentication required; this is not signed-in browser acceptance.
- `node node_modules/vitest/vitest.mjs run tests/local-runtime-config.test.ts tests/local-dashboard.test.ts tests/local-cleanup.test.ts`: **7 passed**. Initial sandbox execution failed before tests with `spawn EPERM`; the permitted rerun passed.
- Default and offset-20000 profiles validated through `docker compose ... config --format json`: project names, separate non-external volume names, ownership labels, loopback mappings and LiveKit TCP/UDP target ports passed. Script: ignored `.tmp/verify-compose.mjs`.
- `node node_modules/typescript/bin/tsc --noEmit` and `node node_modules/typescript/bin/tsc --noEmit -p apps/mobile`: **passed**. No Android compilation was attempted.
- Targeted ESLint and `git diff --check`: **passed**. The full application suite was not repeated.
- No live cleanup was executed against the running acceptance environment; cleanup verification used synthetic inventory tests and source review. The environment stays available for manual acceptance.
- Startup emitted an existing Node TLS-IP-server-name deprecation warning; it did not prevent readiness.

Evidence checked at **2026-12-26 12:50 IST**: ignored `.tmp/acceptance-verification.json`, `.tmp/acceptance-existing-containers.json`, `.tmp/acceptance-existing-volumes.txt`, `.tmp/acceptance.out.log`, `.tmp/acceptance.err.log`. The early launcher diff snapshot is `.tmp/acceptance-launcher.patch`; review the current Git diff for final documentation and untracked additions too.

| Listener | Port / URL |
|---|---|
| Dashboard | http://localhost:25175 |
| Member | http://localhost:25173 |
| Admin | http://localhost:25174 |
| Gateway / webhook | 38444 / 38445 |
| PostgreSQL / Valkey | 55434 / 56380 |
| LiveKit HTTP / TCP / UDP | 27880 / 27881 / 27882 |
| Events | 28110 |


## Automated web acceptance results

Final matrix: **49 PASS, 3 FAIL, 2 BLOCKED, 1 NOT TESTED** across **55 scenarios**. This is a local browser run, not production or physical-device acceptance. The runtime was reused throughout; its PID remained `30632` with the original start time. Browser client code was reloaded to verify the logout fix; no server/container restart was performed.

Browser: installed **Chrome 159.0.8154.108**, headless, using the already installed `playwright-core`, portable Node 24.24.0 and existing Sharp dependency. Three separate account contexts were used; a fresh context was used for the post-fix logout retest. All accounts were reserved `example.test` fixtures. All coordinates and media were synthetic. No API responses were mocked. Real requests traversed Vite, APISIX, service authentication and the isolated databases/workers.

Every row below inherits release **`310e856ca311c068ede854cd9c34e0fe782d48e4`** and the environment/ports above. The [machine-readable final matrix](evidence/2026-12-26-pavi/final-results.json) repeats the exact commit and complete environment in **each test record**, together with expected/actual result, status, owner, timestamp and evidence. Selected sanitized screenshots, before/after network status evidence and the synthetic WebP are committed under `evidence/2026-12-26-pavi/`. Raw harness/network diagnostics remain local and ignored. Published evidence contains no bearer, refresh, OTP or MFA credentials.

The raw attempt ledger remains local at ignored `.tmp/web-acceptance/results.json`; the committed final matrix contains the reviewable final outcomes. Some attempts used an overly exact wrapped-select label, an event/poll detail screen that needed resetting, or a read before an asynchronous write completed. Those harness failures were corrected before the final classification. Superseded combined rows were replaced by the granular rows below; they are not counted as additional product defects.

### Confirmed defects and owner handoff

| Defect | Initial evidence | Current state / owner |
|---|---|---|
| Local seed profiles all used the generic name `Member` | Groups returned three identical profile names; roster rendered ID fallbacks. | **Fixed locally; separate draft review change - Pavi.** Current isolated profiles corrected through the real Profile UI; three named demo members verified. Launcher seeding now sets each reserved account name, including existing profiles. New startup of that seeding loop was not repeated. |
| Active Location point survived explicit logout | [Before-fix JSON](evidence/2026-12-26-pavi/logout-before-fix.json): share/point existed before logout; auth DELETE 204 and old-token 401 succeeded, but peer still saw the point after 12 seconds; no share DELETE occurred. | **Fixed locally; separate draft review change - Pavi.** Shared client cleanup runs before session revocation. [After-fix JSON](evidence/2026-12-26-pavi/logout-after-fix.json) proves share DELETE 204 precedes auth DELETE 204 and peer snapshot is empty. No Identity service/RPC change. |
| Newly created circles cannot deliver event announcements or reminders in this local launcher | Both UI announcements returned HTTP 202, but no fresh-circle announcement arrived in 20 seconds. A reminder due in about 5 seconds produced no recipient row in 30 seconds. Source: `scripts/local/app.mts` resolves `rosterSessions.get(groupId)` but registers only the seeded circle. | **Unfixed - Niviya, local Notifications wiring.** Three failed matrix rows are symptoms of this one callback/configuration limitation. Seeded-circle announcement, sender exclusion and live reminder controls passed. No Notifications implementation was changed. Suggested owner action: use the established authorized member-list interface instead of a seeded-session-only map, then rerun the fresh-circle cases. |

### Boundaries and blockers

- Native Chrome geolocation watch returned `POSITION_UNAVAILABLE` (code 2), while direct synthetic position reads worked. Movement testing used the existing synthetic watch helper; its test emitter needed restoration after a TypeScript init-script helper issue. The final logout retest used a self-contained synthetic geolocation provider. Real permission checks, Location client logic, APIs, gateway, storage and map tiles remained in the tested path. **Native watch remains BLOCKED; synthetic movement is not proof of device GPS behavior.**
- Production Arrival Alerts delivery stayed disabled/unconnected. Local alert consent, pin selection and revocation were exercised. Niviya's Notifications integration and Nandha's trusted account-status dependency remain prerequisites; Teacher Tracking was not implemented.
- Audio/video used Chrome fake microphone/camera devices with real LiveKit. Two decoded 1280x720 video streams and live tracks were observed. No physical microphone/camera, phone, Android build or device acceptance is claimed.
- The expiry test waited for the actual 120-second **Location share** deadline, then verified a late point returned HTTP 409. Browser refresh-cookie restoration and explicit session revocation were checked separately; no server clock or token lifetime was altered.
- Logout cleanup failure still permits logout. If its authenticated stop request cannot reach the server, the share/point can persist until its configured expiry. The fix orders successful cleanup correctly; it does not claim network failure guarantees.

### Regression and isolation verification

- Fixture-name checks: `vitest run tests/member-names.test.ts tests/group-member-names.test.ts` -> **10 passed**.
- Logout regression: the new focused test first failed because `onBeforeLogout` did not exist. After implementation, `vitest run tests/member-session.test.ts tests/location.test.ts tests/location-client.test.ts` -> **27 passed, 1 skipped**. The skipped case is the existing opt-in PostgreSQL integration test because `GROUPS_TEST_URL` was not supplied; no existing database suite was reset or rerun.
- Root TypeScript and mobile TypeScript checks passed after the logout change. Targeted ESLint for the changed client, launcher and regression-test files passed; `git diff --check` passed. No Android compilation was attempted. Previous 192/18 acceptance and merged PR checks were not repeated.
- [Final isolation evidence](evidence/2026-12-26-pavi/final-isolation.json), checked **2026-12-26 13:37 IST**: all **24 pre-existing containers** retain their IDs, start times and states; all **10 pre-existing volumes** remain present. The earlier mount capture required non-ASCII normalization, as described above. This is lifecycle/mount evidence, not a content checksum of shared databases.
- The original runtime stayed running. No container or volume was stopped, removed, restarted or reset during this browser run. Only automation-owned browser contexts were closed. Changes were uncommitted during acceptance; review preparation publishes separate draft branches while preserving the original running checkout unchanged.

### Files changed by this browser-acceptance continuation

- `packages/member-ui/session.ts`, `packages/location-ui/LiveLocation.tsx`, `tests/member-session.test.ts`: ordered logout cleanup, optional feature registration, disposal/unregister/failure regressions.
- `scripts/local/app.mts`: distinct reserved synthetic fixture profile names. The earlier configurable-port/project/cleanup changes remain under review and were preserved.
- `learning/services/location/13-arrival-alerts.md`, `learning/browser/02-sessions.md`, `learning/tasks/06-local-runtime.md`: logout ordering, fixture correction and the seeded-circle Notifications limitation.
- This acceptance record and the related team-task links/status. Raw automation harnesses stay under ignored `.tmp/web-acceptance/`; the selected sanitized artifacts are committed beside this report. No new dependency was installed.

### Authentication

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| AUTH-1 - Synthetic account UI OTP sign-in, isolated browser context | OTP accepted and authenticated member shell appears | nandha.demo@example.test; verification HTTP 200; own context; credentials retained only in memory | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| AUTH-2 - Synthetic account UI OTP sign-in, isolated browser context | OTP accepted and authenticated member shell appears | pavi.demo@example.test; verification HTTP 200; own context; credentials retained only in memory | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| AUTH-3 - Synthetic account UI OTP sign-in, isolated browser context | OTP accepted and authenticated member shell appears | mohan.demo@example.test; verification HTTP 200; own context; credentials retained only in memory | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| AUTH-4 - Session isolation across three contexts | Each browser displays only its own identity | Three distinct user IDs and signed-in labels in separate contexts | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| AUTH-5 - Browser session restoration | Page reload restores each account through its own refresh cookie | Three contexts reloaded during synthetic sensor setup; each restored its own signed-in member shell without another OTP. | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| AUTH-6 - Logout revocation and isolated contexts after fix | Departed bearer is denied and other accounts remain authenticated | Signed-out token HTTP401; other two contexts HTTP200 | **PASS** | Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |

### Groups

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| GRP-1 - CircleUp demo: three named members | Seeded circle shows three synthetic members with meaningful names | Three members; Groups API resolves all names; UI shows You owner plus Pavi synthetic and Mohan synthetic. Initial generic seed names corrected via Profile UI. | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/demo-three-named-members.png) |
| GRP-2 - Create fresh circle through UI | New owned group appears | Fresh synthetic circle created through screen; groupId 44a30ac3-972c-4833-a4e6-4da136f3efb5 | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/groups-named-members.png) |
| GRP-3 - Email invitation and acceptance UI | Intended recipient accepts and membership becomes visible | Email-targeted link uses isolated port; recipient accepted; two members | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| GRP-4 - Decline invitation UI | Declining does not create membership | Recipient declined; membership stayed at two | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| GRP-5 - New invitation after decline | Recipient can accept a fresh invitation | Fresh invitation accepted; circle active with three members | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| GRP-6 - Remove member through owner UI | Removed member loses roster and Location access | Owner removed member; removed roster HTTP 404, Location HTTP 403 | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| GRP-7 - Member leaves circle UI | Leaving removes membership and ends private Location access | Leave UI succeeded; subsequent Location HTTP 403 | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| GRP-8 - Non-owner authorization | Member cannot remove peers; unauthenticated roster denied | Unauthorized removal HTTP 403; anonymous roster HTTP 401 | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |

### Location

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| LOC-1 - Real map tiles and required attribution | Real external map tiles load; provider and copyright attribution visible | data-map-tiles-ready=true; 46 OpenFreeMap resources; external provider attribution rendered | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/real-map-tiles-attribution.png) |
| LOC-2 - Location permission denied in isolated context | Clear denial message and no share POST | Verified browser permission=denied in correct context; clear UI message; zero new shares | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-3 - Explicit consent and cancellation | No share or point POST until explicit confirmation | Cancel consent; no active share and no share creation | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-4 - Two simulated sensor watch streams | Two independent points visible through real Location service | Repository synthetic watch helper (emitter restored after tsx init helper issue); real backend and two map positions | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/two-synthetic-locations.png) |
| LOC-5 - Synthetic movement | New coordinate observed by peer | Peer snapshot moved to (0.0015,0.0015) | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-NATIVE - Native Chromium geolocation watch | Native watch produces continuous synthetic positions | Installed Chrome native watch returns POSITION_UNAVAILABLE (code 2), while direct synthetic getCurrentPosition succeeds. Further motion uses repository tests/helpers/map-geolocation.ts; real services unchanged. | **BLOCKED** | Test environment | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-9 - Real two-minute share expiry | Expired member positions disappear and late points are rejected | Real 120-second deadline elapsed; shares empty; post-expiry point HTTP 409 | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-7 - Explicit Stop sharing UI | Only stopped member point disappears; other share remains | Stop cancelled browser watcher and durable share; peer share remains | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-8 - Arrival Alerts explicit opt-in and revoke | Selected pin alert requires separate consent; revoke keeps sharing | Pin chosen; separate checkbox initially unchecked, explicit opt-in saved; revoke removed alert while share remained; then stopped | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/arrival-alert-revoked.png) |
| LOC-6 - Stationary refresh with no synthetic movement emissions | Thirty-second bridge refresh resends position while stationary | No manual watch emissions after initial fix; bridge getCurrentPosition refresh produced another HTTP 204 after >=30s; point remains | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-10 - Leaving Location screen | Navigating away stops collection and durable sharing | Home navigation unmounted Location, cleared watcher and stopped server share | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-11 - Permission revoked during sharing | Collection stops and share disappears after browser permission withdrawal | Mid-share permission revocation removed browser watcher and server share | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-12 - Production Arrival Alerts inbox delivery | Production consumer remains disabled until owner integration | Only local alert consent/revocation is covered; production fanout intentionally unconnected, with Notifications/Identity prerequisites pending. | **BLOCKED** | Niviya / Nandha | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-13 - Membership revoked during active sharing | Removed browser stops collection; private point absent after restored circle activation | Prior removal verified watcher count 0 and removed-member HTTP 403. Below-minimum group also denies owner Location. After re-inviting to restore three members, old point remains absent. | **PASS** | Pavi | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| LOC-14 - Logout cleanup ordering and peer privacy after fix | Share DELETE succeeds before auth logout; no residual peer point | Fresh browser picked up client fix; active point confirmed first; share DELETE204 precedes auth DELETE204; watcher0; peer has no residual share/point | **PASS** | Pavi | [artifact](evidence/2026-12-26-pavi/logout-after-fix.json) |

### Photos

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| photo-upload-ready - Photos: upload and processing | Upload a synthetic PNG from the real Memories UI and wait for image processing. | Real UI uploaded synthetic photo acceptance-photo-16660779; API reports ready. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| photo-view-download - Photos: preview and download | Preview opens; browser download decodes as expected synthetic image | Preview UI opened; downloaded-synthetic.webp saved and decoded as WebP 128x96; synthetic fixture deleted via UI | **PASS** | Mohan | [artifact](evidence/2026-12-26-pavi/downloaded-synthetic.webp) |
| photo-folder-cover - Photos: folders and cover | Create folder; move synthetic image; set and clear cover through UI | 128x96 synthetic image filed in new folder; coverPhotoId matched image; Clear folder cover persisted null; prior failure was locator scoped to photo instead of folder card | **PASS** | Mohan | [artifact](evidence/2026-12-26-pavi/photo-folder-cover.png) |
| photo-delete - Photos: deletion | Delete the synthetic photo in the browser UI and verify it no longer appears. | Synthetic photo was deleted through UI and disappeared from the API album list. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |

### Expenses

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| expense-equal-split - Expenses: equal split | Create and verify a equal split through the real Expenses UI. | equal split saved as 3000 minor units across 3 members. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| expense-fixed-split - Expenses: exact-amount split | Create and verify a fixed split through the real Expenses UI. | fixed split saved as 3000 minor units across 3 members. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| expense-percent-split - Expenses: percentage split | Create and verify a percent split through the real Expenses UI. | percent split saved as 3000 minor units across 3 members. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| expense-settlement-confirm - Expenses: settlement confirmation | Record a suggested payment and confirm receipt in the recipient UI. | Settlement 29c636e6-3a05-4aa3-a87c-4108358092e5 moved from pending to confirmed through recipient UI. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| expense-balances - Expense balances after confirmed settlement | Ledger sums to zero; one debtor settled and remaining debtor owes INR 30 | Confirmed Pavi payment cleared INR 30 debt; owner +3000, Mohan -3000, Pavi 0 minor units; sum zero | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |

### Events

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| event-create-and-reminder - Events: first-account creation and reminder metadata | Create a synthetic event in UI and verify reminder settings in the real API. | UI created acceptance-event-bbdbc7b1; API confirms one-hour reminder metadata. | **PASS** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-create-second-account - Events: second-account creation | Create a second synthetic event from another signed-in account. | Second signed-in account created acceptance-event-second-5d8da581 through Events UI. | **PASS** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-rsvp-nandha - Events: RSVP replacement on first event | Replace the RSVP on acceptance-event-bbdbc7b1 from Yes to Maybe and await both real API writes. | UI opened acceptance-event-bbdbc7b1; real RSVP PUT responses were 200 then 200; detail confirms Maybe. | **PASS** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-notify-nandha - Events: fresh-circle announcement from Nandha | UI announcement creates recipient inbox item and excludes sender | Nandha synthetic event: real UI announcement accepted HTTP202, but no fresh-circle announcement appeared within20s. Final recipient fresh-circle announcements=0. Launcher rosterSessions has only seeded CircleUp demo; recipient callback fails for new groups. | **FAIL** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-rsvp-pavi - Events: RSVP replacement on second event | Replace the RSVP on acceptance-event-second-5d8da581 from Yes to Maybe and await both real API writes. | UI opened acceptance-event-second-5d8da581; real RSVP PUT responses were 200 then 200; detail confirms Maybe. | **PASS** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-notify-pavi - Events: fresh-circle announcement from Pavi | UI announcement creates recipient inbox item and excludes sender | Pavi synthetic event: real UI announcement accepted HTTP202, but no fresh-circle announcement appeared within20s. Final recipient fresh-circle announcements=0. Launcher rosterSessions has only seeded CircleUp demo; recipient callback fails for new groups. | **FAIL** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-reminder-live-due - Events: fresh-circle due reminder | Real due reminder appears in recipient inbox | Synthetic event created HTTP201 with start+65s and reminder offset1 minute; no recipient reminder within30s. Final fresh-circle reminders=0. Same seeded-only local roster callback limitation. Seeded-circle reminder control passed. | **FAIL** | Niviya | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| event-seeded-notification - Seeded circle announcement and sender exclusion | Other member receives UI announcement; sender gets no copy | API fixture in seeded circle; real UI Notify everyone/Send notification HTTP 202; recipient inbox +1, sender unchanged; inbox UI rendered announcement | **PASS** | Niviya | [artifact](evidence/2026-12-26-pavi/seeded-event-recipient-inbox.png) |
| event-seeded-reminder - Seeded circle live reminder delivery | Due reminder delivered by existing workers and visible in inbox | API event starts in 65s with reminder offset 1 minute; real scheduler/outbox/consumer delivered after about 5s; recipient inbox UI shows reminder | **PASS** | Niviya | [artifact](evidence/2026-12-26-pavi/seeded-event-reminder-inbox.png) |

### Polls

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| poll-create-ui - Polls: creation | Create a synthetic poll using the real Polls UI. | Created acceptance-poll-e0e8e6e2 in the Polls UI. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| poll-vote-change - Polls: vote and change vote | Changing vote replaces the previous option | After asynchronous UI vote updates completed: first option 0, second option 1, total 1; prior failure was early read | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| poll-winner-existing-close-ui - Polls: winner closure | Close the existing one-vote winner poll through UI and verify its final API result. | UI closed acceptance-winner-377a8324; API result=winner, winnerOptionId=9b2fc979-2b1c-4d61-b291-ace6ce5d8042; UI shows Winner. | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| poll-tie-close-ui-result - Polls: tie closure | Create and close a tied poll, then read its final Tie status in UI. | API closed acceptance-retry-tie-321fc1fb as tie; UI detail badge is "Tie · Tie one, Tie two". | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |
| poll-no-votes-close-ui-result - Polls: no-vote closure | Close a poll with no votes and read its final No votes status in UI. | API closed acceptance-retry-empty-57f047b4 with zero votes; UI detail badge is "No votes". | **PASS** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |

### Calls

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| call-ringing-decline - Audio ringing and decline | Second account declines through UI and caller sees one decline | Real call rang second browser; Decline HTTP 204; response=declined; caller ended only this synthetic call | **PASS** | Nandha | [artifact](evidence/2026-12-26-pavi/audio-declined.png) |
| call-video-join-media-leave - Fake-media video call | Two contexts join real LiveKit; microphone/camera controls and leave work | Two real LiveKit participants; fake-device mic mute/unmute, camera off/on, leave HTTP 204; video metadata [{"width":1280,"height":720,"readyState":4,"liveTracks":1},{"width":1280,"height":720,"readyState":4,"liveTracks":1}]; browser simulation only | **PASS** | Nandha | [artifact](evidence/2026-12-26-pavi/video-fake-media-two-participants.png) |

### Physical-device boundary

| ID / scenario | Expected | Actual | Status | Owner | Evidence |
|---|---|---|---|---|---|
| PHYSICAL-1 - Physical Android and actual GPS/media hardware | Physical-device acceptance requires real-device evidence | Browser simulated coordinates and Chrome fake camera/microphone are not physical-device acceptance. No Android compilation or device tests attempted. | **NOT TESTED** | Mohan | [ledger](evidence/2026-12-26-pavi/final-results.json) |

## Review and remaining work

Review the separate draft logout, fixture, runtime and evidence PRs before merge. Pavi's Groups/Location browser scenarios pass with the documented synthetic-sensor boundary. Niviya needs to resolve the fresh-circle notification roster callback and rerun the three failed cases. Production Arrival Alerts, trusted account-status integration, native GPS watch and physical Android acceptance remain outside the passed browser result.

The isolated applications remain available at the URLs above. Synthetic circles, events, polls, folders, expenses and ledger entries created by this run remain in the isolated database; uploaded test photos were deleted through the tested UI. Nothing was cleaned up by deleting containers, volumes or shared data.

## Review delivery boundary

The browser matrix above was collected on release `310e856ca311c068ede854cd9c34e0fe782d48e4` with the combined local acceptance changes. Review branches were first prepared at release `fe5ac54a332644d74b0f297b4006ffc236b4a1bc`, then updated for publication to `7bac1bc` after the CU-127 browser-regression and CU-084/CU-090 Groups admin changes reached release. The release-side optional admin Groups grants in `app.mts` are preserved. This newer release was not deployed into the original running acceptance instance, and the earlier browser matrix is not claimed as a fresh full test of that release.

Review also identified a replacement-login race during awaited logout cleanup. The privacy review branch adds session identity/generation checks and a targeted regression; that review-only follow-up is separate from the already recorded browser cleanup-order test. The follow-up passed [31 focused session regressions](evidence/2026-12-26-pavi/privacy-review-regression.json); the privacy PR records its full validation boundary. The original running checkout and environment are not changed to deploy the review follow-up.

For Niviya's reproduction and sanitized request/response evidence, see [the three Notifications failures](pavi-notifications-handoff-2026-12-26.md). No Notifications implementation is included in these review changes.


## Published review changes and targeted integration

All four PRs are drafts targeting `release`; none was merged. Implementation commits were published with the account's GitHub noreply author address after GitHub rejected private-email authorship. Original working changes were preserved byte for byte.

| Scope | Draft PR | Published implementation/evidence commit |
|---|---|---|
| privacy | [#109](https://github.com/Nandha1306/CircleUp/pull/109) | `83f684cd20dd504f5a14058d7e17358a4aacf4c4` |
| profiles | [#110](https://github.com/Nandha1306/CircleUp/pull/110) | `8b30e3aea435071c17da48ec7717caf3af016382` |
| runtime | [#111](https://github.com/Nandha1306/CircleUp/pull/111) | `b379aeb2beaac378aabef03cd2ca2970e9b66f73` |
| evidence | [#112](https://github.com/Nandha1306/CircleUp/pull/112) | `2627ecea1d6b0d25df7c184248ade9050d01855f` |

A focused follow-up after publication tested the final reviewed privacy client (`83f684c`) against the existing isolated backend on release `310e856`, using the same two synthetic accounts in separate Chrome contexts. Client assets came from a temporary Vite server at port 27173, transparently routed into the existing authorized member origin 25173; real `/v1` requests continued through the original gateway and services. No API responses were mocked, backend security setting changed, dependency installed, or existing runtime restarted. The temporary server and its browser were closed after testing.

| Scenario | Expected | Actual | Status | Owner | Sanitized evidence |
|---|---|---|---|---|---|
| Final reviewed client logout | Active share is removed before session revocation; a peer cannot read it afterwards | Share DELETE204 precedes auth DELETE204; peer snapshot shares is empty | **PASS** | Pavi | [network and peer snapshot](evidence/2026-12-26-pavi/privacy-final-client-browser.json) |
| Existing environment preserved during publication | Containers, volumes, mounts and original process remain intact | 24 container states/start times unchanged, 10 volumes retained, PID30632 still has original start time | **PASS** | Pavi | [read-only comparison](evidence/2026-12-26-pavi/review-publication-isolation.json) |

The first temporary-origin sign-in was denied HTTP403 by the existing origin checks. A subsequent request hit normal OTP cooldown HTTP429; testing resumed successfully after the cooldown at the authorized origin. These setup attempts did not alter auth controls or data. Synthetic geolocation was used; this does not resolve native-watch or physical-device acceptance. The original 55-scenario matrix remains 49 PASS / 3 FAIL / 2 BLOCKED / 1 NOT TESTED; these focused follow-ups are additional evidence, not a repeated matrix.

All four first-published heads passed 16/16 hosted checks ([recorded check links and head commits](evidence/2026-12-26-pavi/publication-ci.json)). The documentation-only follow-up that adds this evidence will trigger its own checks; the three implementation heads are unchanged. No workflows were manually rerun.

Remaining dependencies: review/approval and the latest documentation-head CI; a future reviewed launcher startup to verify the name-seeding correction on a newly provisioned database; Niviya's fresh-circle recipient integration and three-case retest; Nandha's trusted account-status dependency before production Arrival Alerts; native GPS/physical-device acceptance. Existing runtime reuse intentionally avoids redeploying launcher changes merely to recheck fixtures. No additional unblocked Groups/Location defect was found in the final-client check.
