# Pavi demo acceptance — 27 December 2026

> **Morning run, up to 09:12 IST.** The [second run](demo-2026-12-27/second-run.md) replaces
> what this page says about Part B and `pnpm check`. The app was restarted at 09:46 and stopped at
> about 10:13, so the links, processes and certificate time below are out of date.

**Browser acceptance: PASS. Physical Android acceptance: BLOCKED.** Two fresh
four-account browser rehearsals passed; a full device-inclusive rehearsal is
not accepted. This report was consolidated at **27/12/2026, 09:12:05 IST**.

## Release and environment

- Tested release: `9110cdedd1b04483cf4cd8e09d1adfb630a17be6` (`9110cde`, includes merged PR #132).
- Local branch/worktree: `test/pavi-demo-acceptance-20261227`,
  `.worktrees/pavi-demo-acceptance-20261227`. Evidence and tracker edits are
  **local, uncommitted and unpublished**; no implementation commit or new PR.
- Isolated Compose project `circleup-pavi-demo-20261227`, offset `23000`;
  fresh database volume `circleup-pavi-demo-20261227_local-postgres`.
- [Member](http://localhost:28173), [admin](http://localhost:28174),
  [local OTP dashboard](http://localhost:28175). Gateway `41444`, webhook
  `41445`, PostgreSQL `58434`, Valkey `59380`, LiveKit
  `30880/30881 TCP, 30882 UDP`, Events `31110`.
- Reused Node `v24.24.0`, pnpm `10.28.2`, installed Playwright and Chrome
  `159.0.8154.108`; cached dependencies. No runtime/browser download.
- Ports and fresh project/volume were checked before startup. Migrations and
  three synthetic demo accounts were created; `LOCAL_APP_READY` observed at
  08:17:08 IST. Final member/admin/dashboard HTTP status: 200; PostgreSQL,
  Valkey and LiveKit healthy, isolated gateway running.
- Six independent synthetic member contexts were used over the run. Actual
  services, PostgreSQL, Valkey, RPC authorization and LiveKit were exercised.
  Only coordinates and browser camera/microphone devices were synthetic.
  Headless media does **not** prove physical sound, microphone, camera or GPS.
- Earliest certificate expiry: **28 December 2026, 08:16:23 IST**. Nandha's
  morning preparation must address only the assigned demo instance before
  that deadline; no running environment was restarted during acceptance.

## Results

Every individual observation has scenario, expected/actual result, status,
timestamp, release, tester and attempt references in [scenarios.json](demo-2026-12-27/scenarios.json).
[All 203 attempts](demo-2026-12-27/attempts.json) are retained;
these include repeated layout observations and harness corrections and are
**not 203 independent test-suite cases**. Final acceptance
observations: 158 PASS,
0 FAIL,
12 BLOCKED,
1 NOT TESTED.
The separate preliminary R1 rehearsal remains a harness FAIL in the ledger.

| Feature/scenario | Expected | Actual/status and evidence IDs |
| --- | --- | --- |
| Authentication/session separation | Local OTP sign-in; distinct accounts; admin MFA | **PASS.** Six separate synthetic member contexts; admin email OTP + authenticator; expired admin workspace required reauthentication. Credentials remained in memory. `AUTH-admin-resume`, `AUTH-admin-expiry` |
| Groups/invitations | Fresh circles and email-targeted link acceptance | **PASS.** J1 had three members; R1/R2/R3 each had four. Manual link acceptance only; no provider email or phone verification. `*-GROUP` |
| Teacher setup | Admin lowers both minima, grants teacher role; class roster and guardian approvals | **PASS.** Identity and Groups 18→13, synthetic teacher/class/two adults/teen/parent setup completed once; original minima restored. `TEACHER-*`, `TEEN-PARENT-ACCOUNT` |
| Class privacy | Teacher sees adults; classmates cannot; teen needs separate location consent | **PASS.** Teen POST 403 before consent, parent PUT 204, teen POST 201, teacher sees point and classmate API excludes it; parent DELETE 204 removes teacher access. Repeated existing-class walkthroughs `R2/R3-teacher-walkthrough` |
| Location/map | Explicit consent, synthetic movement, stop, tiles and controls | **PASS.** No share before confirmation; another account saw movement; stop DELETE 204 removed share. Real OpenFreeMap tiles and attribution; fit/zoom and 390px rendering checked. `*-location-consent-move-stop`, `UI-map-controls` |
| Arrival Alerts, local inbox | Consented arrival goes once to other eligible members without location disclosure | **PASS locally.** Sender 0, two recipients 1 each; repeated inside-pin point did not duplicate; notice had no coordinates/pin label. Real local Identity/Groups/Location/Notifications integration. `J1-arrival-local-inbox`. Production remained disabled |
| Equal/fixed/percentage expenses | Independently calculate shares and balances | **PASS.** Three INR30 expenses: equal 10/10/10; fixed 5/10/15; percent 20/30/50→6/9/15. See independent ledger below. `J1-expense-equal/fixed/percent` |
| Expense edit/delete | Invalid fixed-share total blocked; corrected edit and deletion affect ledger | **PASS.** Disposable INR12 expense edited to INR33 equal, expected -11/-11/+22 verified; soft deletion restored settled zero. `J1-expense-edit-delete` |
| Payments/confirmation | Pending payment does not change balances; receipt confirmation does | **PASS.** J1 two payments; R2/R3 each three payments. Separate account confirmation; all final balances zero. `J1-expense-settle`, `R2/R3-expense-rehearsal` |
| Photos/folders | Upload, preview, download, folder/move/cover/delete | **PASS.** Synthetic PNG processed to Ready; preview decoded; folder and cover persisted; owner delete and admin removal cleared stale covers. Recipient downloaded valid 128×96 WebP, 102 bytes, SHA256 `578bd28c2dd20ea7893a9dcc53e26207f6544303d344b4dd793b700528ba055b`. `J1-photo-*`, `PHOTO-*` |
| Photo report/moderation | Another member reports; admin removes only that photo and resolves | **PASS.** Existing report continued after admin session expiry; no duplicate report created. Album excluded removed photo. `J1-photo-report-remove` |
| Events/RSVP | Different accounts create events; Yes→Maybe replaces RSVP | **PASS.** Mohan and Nandha owned fresh runs; Maybe count 1 after replacement. Default 60-minute reminder stored; live due-time delivery not tested in this assignment. `R2/R3-event-*` |
| Notifications audience | Three recipients each get one; sender excluded | **PASS.** In both four-member rehearsal circles: each other member got one photo, expense and announcement notice; sender got zero. Each debtor got one own settlement confirmation. `R2/R3-notification-recipient-counts` |
| Polls | Create, change vote, close with winner and create event | **PASS.** Option A 0/B 1 after vote change; closed winner and linked event. Tie/no-vote cases were previously covered and not repeated. `R2/R3-poll-*`, `J1-poll-vote-change-close-winner-event` |
| Group/direct calls | Voice/video, ringing, mute/camera, decline, leave/rejoin | **PASS with fake browser media.** All four group/direct audio/video combinations used real local LiveKit. Group decline and leave/rejoin passed; direct decline returned 204 and non-recipient got 404 NO_ACTIVE_CALL. `J1-call-*`, `CALL-direct-decline-targeting` |
| Call capacity | Admin cap 2 rejects third; restore original policy | **PASS.** Caller + second joined; third read full-call message. Cap restored to 8 after every run. `*-call-capacity*` |
| UI/layout/readability | Desktop/mobile, navigation, states, dialogs, visible focus | **PASS for inspected screens.** Member Home/circles/location/Memories/Notifications/Profile and admin Identity/Groups/Calls/Teachers/Reports sampled at 1440/390/320px, plus populated maps/expenses/photos/call controls. No horizontal overflow. Preview/delete/report/consent flows and blank-reason validation exercised; 3px keyboard focus visible. Three primary contrast samples 15.52:1, 14.47:1 and 12.9:1; not a full WCAG audit |
| Android current acceptance | Connected compatible artifact, trusted gateway and synthetic locations | **BLOCKED.** `adb devices -l` empty at 08:16 IST. No APK built/installed, native permission/background/expiry/logout/membership-loss, current Arrival or current Report Photo phone pass claimed |
| Part B | Run only after mandatory Part A complete | **BLOCKED / not executed.** Physical Android Part A remains blocked. No latency/4G/full keyboard-only/pnpm-check claim |

### Independent expense ledger

Before settlement, J1 payer Nandha paid INR90. His own shares were
10 + 5 + 6 = INR21, so **+69** was expected. Pavi owed
10 + 10 + 9 = **29**; Mohan owed 10 + 15 + 15 = **40**.
The API returned +6900/-2900/-4000 minor units. Separate INR29/40 payments
did not alter balances while pending; recipient confirmation settled them.
The later disposable edit/delete restored the same zero ledger.
R2/R3 each used INR12 split into four INR3 shares: payer +9 and three
debtors -3; three confirmations produced zero. No money was transferred.

## Two accepted browser rehearsals

| Run | Owner | IST window | Result |
| --- | --- | --- | --- |
| R2 | mohan.demo@example.test | 08:52:44–08:54:04 | **PASS**, all 16 browser scenario/layout rows |
| R3 | nandha.demo@example.test | 08:54:43–08:56:08 | **PASS**, all 16 browser scenario/layout rows |

Both used fresh four-member circles with existing isolated signed-in contexts.
Their teacher privacy segments reused the already-created class and passed
separately; signup, teacher-role grant and class creation were tested once.
These are automated rehearsals of the browser flows, not a spoken team or
physical-device rehearsal. Task 12 remains partial on that basis.

### Harness failures and reconciliation

Preliminary J1/R1 attempts exposed wrong selectors, premature asynchronous
assertions and one action-file read/write race. Examples: Scope/Saved pin
labels include select-option text; folder cover controls are on the folder
card; editing an expense starts from fixed shares; votes/RSVPs require waiting
for each write; Arrival inbox kind is `location_arrival`, not the stream type
`location.arrival`. Admin session expiry required ordinary reauthentication.
The harness was corrected, existing successful writes inspected without
duplicating fixtures where possible, and two subsequent fresh rehearsals
passed. R1 is retained as an unsuccessful preliminary harness rehearsal.
The browser harness resumed after its action-file race; app/runtime never
restarted. There were **zero page JavaScript errors** in both harness runs.

## Defects, owners and exclusions

- **No confirmed P0/P1 application or UI defect** remained from this pass;
  no application/launcher change, fix commit, fix PR or CI run was required.
  Full suite and `pnpm check` were not rerun; Part B is gated.
- **Mohan/Pavi:** current physical Android prerequisites and Location lifecycle
  remain blocked. Existing CU-127 evidence was reviewed, not rerun or counted
  as a new device pass; [Mohan evidence](../mohan/cu127-latest-phone-pass.json).
- **Niviya:** browser journeys and exact local inbox audiences passed. Places,
  regions/organization suggestions and OS browser notices remain her separate
  tasks; no overlapping consumer/provider implementation was changed.
  [Handoff drafts](pavi-handoffs-2026-12-27.md) are prepared; direct team contact
  or owner acknowledgement is **not claimed**. Open PR #136 already owns the
  stale PR #132 documentation correction; it was not modified or merged.
- Exclude phone GPS/background/permission, phone Arrival/Report Photo, physical
  call sound/vibration and 4G performance from the demo until device evidence
  exists. Use separate browser profiles; describe fake-media limits honestly.
- Automatic invitation email, phone verification/invites, real emails,
  production Arrival delivery, event edit/cancel and unapproved Teacher
  Tracking were not implemented or enabled.

## Preservation and final state

[Environment evidence](demo-2026-12-27/environment.json): all 32 pre-existing
container IDs/states/start times/mounts matched the startup baseline and all
12 pre-existing volumes remained. No container/volume was stopped, removed,
restarted or reset; no old stream was deleted, acknowledged or trimmed by
the harness. Original runtime PID 30632 remained at its original start time;
new runtime PID 37196 remains running. Only this harness's browsers were closed.
All four ordinary test circles and the class had zero active shares at the
final read; Identity/Groups minima were 18 and call limit 8. Synthetic fixture
history and fresh database volume remain for review. Existing worktrees and
unrelated mobile/launcher changes were not edited, staged or committed.

## Screenshots and status checkpoints

[Evidence index](README.md) lists masked screenshots and the complete ledgers.
No before/after defect pair is provided because no P0/P1 fix was made.
[2 PM draft](pavi-status-2026-12-27-1400.md) and
[6 PM draft](pavi-status-2026-12-27-1800.md) are prepared ahead of their times;
they are **not observations made at those future checkpoints**. Update with
actual new owner/device/CI evidence then; respect the 18:00 IST freeze.
