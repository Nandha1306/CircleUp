# Niviya final acceptance handoff - 31 December 2026

## Tested baseline and scope

- Release source: **232aaa5b25063411844a3bead1399bda7b50dc83**. Fetched origin/release and fast-forwarded the clean verification branch from 406c254; preserved other branches, worktrees and local data.
- Reused `circleup-niviya-android`: web http://localhost:5173, admin http://localhost:5174, dashboard http://localhost:5175, local HTTPS Android gateway https://localhost:18444/v1. Runtime started before the fast-forward; there are **no server/web/package/script changes between 406c254 and 232aaa5**. The delta is mobile call decline, tests and documentation. The separate `circleup-niviya-manual` project is also preserved and healthy.
- Installed APK: user reports Mohan's Firebase-configured artifact from **981455cbc733de014eb1a0921e8f555b027e23b6**, on OPPO F25 Pro / Android 16. Package source is `com.anonymous.circleup`. Installed versionName, versionCode and APK SHA256 could not be read after disconnection, so exact binary identity is **unverified**. No APK build/install was performed. Native sign-in and F16 settings placement are user-reported manual passes.
- Latest native call-decline fix [#232](https://github.com/Nandha1306/CircleUp/pull/232) postdates that APK. This session verifies its automated delta only; it does not claim corrected physical acceptance.
- Prior integration result **1,390 passed / 202 skipped, builds passed** belongs to the saved earlier release verification (62cb668). It is retained, not represented as a full run on 232aaa5. No full suite or build was repeated.

## Task-by-task result

**Overall: PARTIALLY VERIFIED for each of V1-V4 and F14-F16.** The scoped checks marked PASS below have evidence; remaining Android, human accessibility and staging checks are BLOCKED. No assignment is claimed fully accepted across all platforms. No new product FAIL was confirmed; failed harness attempts are documented separately.

A PASS applies only to the stated verification mode. Each Android row remains BLOCKED; no overall physical completion is claimed.

| Assignment | Available verification | Remaining / BLOCKED |
| --- | --- | --- |
| V1 Chat switch, [#169](https://github.com/Nandha1306/CircleUp/pull/169) | **PASS** live local off/on; GET, POST and DELETE return 403 while off; a newly created message survives re-enable; existing messages were not modified. **PASS** live web hides Chat and an already-open Chat falls back to Circle on policy refresh. | Android off/on, retention and cross-client behavior: **BLOCKED**, phone intentionally disconnected. |
| V2 Hide disabled features, [#173](https://github.com/Nandha1306/CircleUp/pull/173) | **PASS** all six real admin switches and availability endpoints off/on. Live web removes/restores Chat, Start call, Events/Polls, Money, Map and Photos, with the corresponding Circle shortcuts. Chat open-tab fallback verified live; shared filtering/navigation regressions passed. | Android tabs, shortcuts and disabled destination handling: **BLOCKED**. Do not interpret live Chat fallback as an exhaustive live test of every native deep link. |
| V3 Parent lock, [#168](https://github.com/Nandha1306/CircleUp/pull/168) | **PASS** current disposable parent-lock/preferences DB regressions. Earlier actual web/API evidence retained: ACTIVE parent authorization, forced channels, direct child-disable refusal, persisted preferences and nonempty mute preservation, unlock. Earlier IN test policy was restored to 18-90 per checkpoint; no age policy or guardian fixture was changed this session. | Android parent lock/unlock, child restrictions, mute persistence and reload: **BLOCKED**. Current Android DB has no linked teen; the previous approved teen fixture belongs to the separate manual stack. No new teen or guardian was created. |
| V4 Design/accessibility, [#177](https://github.com/Nandha1306/CircleUp/pull/177), [#223](https://github.com/Nandha1306/CircleUp/pull/223), [#226](https://github.com/Nandha1306/CircleUp/pull/226) | **PASS** actual local web at 360/390/768/1280 x 800: no document horizontal overflow, matching tab/panel IDs, Home/End selection and visible focus. Prior component contrast/layout evidence retained; current palette unchanged. | Native layout and TalkBack: **BLOCKED** by disconnection. Human web screen-reader and exhaustive keyboard-only main journeys remain **BLOCKED** pending participation. Programmatic ARIA checks do not prove screen-reader behavior. |
| F14 Event/poll ordering, [#174](https://github.com/Nandha1306/CircleUp/pull/174) | **PASS** retained 80 focused cases including upcoming/past ordering, newest polls and 31-row pagination fixtures. Relevant repository/order logic is unchanged; those tests were not repeated. The changed mobile event-client suite passed **9/9** now. Prior browser Upcoming/Past checks used synthetic responses, not staging. | Android live Upcoming/Past and newest-poll visual acceptance: **BLOCKED**. |
| F15 Automatic inbox, [#175](https://github.com/Nandha1306/CircleUp/pull/175) | **PASS** retained user-tested web auto-load, individual/all read, badges, filters, refresh and persistence. Current inbox/session regression suite passed; unchanged web scenarios were not repeated. | Android auto-load/refresh/filter/read/navigation: **BLOCKED**. |
| F16 Phone settings, [#176](https://github.com/Nandha1306/CircleUp/pull/176) | **PASS** automated visibility, preference, token/session and notification-handler regressions. Native sign-in and settings placement: **PASS, user-reported**, not newly observed here. | Android allow/deny, saved preferences, foreground/background/ordinary closed-app delivery and taps: **BLOCKED**. Neither Firebase delivery nor OS permission has been verified in this session. Force-stop is a separate OS state and is not promised by ordinary closed-app tests. |
| New integrated regressions | **PASS** the focused UI, notification DB, call/native contracts and both newly added call-decline DB cases listed below. | No latest-release full-suite claim; historical unrelated skipped cases remain unverified. |
| Staging | **BLOCKED** | No approved public HTTPS gateway, authorized staging access/window or delivery recipient scope supplied. Local localhost gateway is not staging. Shared Pavi handoff also flags credential rotation/revocation as unconfirmed; DevOps must confirm privately before real Firebase acceptance. No credentials were inspected or sends attempted. |

## Actual automated results

| Run | Result | Evidence |
| --- | --- | --- |
| Assigned UI/session/availability regressions | 106 passed, 3 initially skipped | [Log](focused-ui.log) |
| Disposable notification DB: phone batch, call push, parent lock, preferences | 39 passed, zero skipped; includes the three initially gated cases above | [Log](notification-db.log) |
| Latest pending decline, native contracts, phone ringing and call-push regressions | 56 passed, zero skipped | [Log](latest-call-regressions.log) |
| Only the two new Calls DB cases from #232 | 2 passed; 21 intentionally excluded by test-name filter, not passed | [Log](latest-calls-db.log) |
| Changed mobile event UI | 9 passed, zero skipped | [Log](event-client.log) |
| Live API switches / Chat enforcement | All selected assertions passed | [Log](live-backend.log), [results](backend-results.json) |
| Live web switches / four widths | All selected assertions passed; Chat success was saved before resuming the remaining cases | [Log](live-web.log), [results](web-results.json), [Chat screenshot](disabled-groups-web.png) |

These runs overlap: do not add their counts as a unique test total. Test databases were new, disposable and removed after use; no existing database/container/volume was reset or removed. The Calls DB checks exercise real migration setup/idempotence, delivery and retry behavior. Tests that mock native notification APIs are not Firebase or physical-device evidence.

## Screenshots

- [Live 360 px](responsive-360-live-web.png), [live 1280 px](responsive-1280-live-web.png). Both show actual signed-in fixture users against real local services.
- [Chat disabled](disabled-groups-web.png), [Events/Polls disabled](disabled-events-web.png).
- All four widths were checked; only representative screenshots were captured. Earlier responsive before/after images remain in [responsive evidence](../responsive/README.md).

## Failures investigated and disposition

No new product defect was confirmed; no fix PR was needed.

1. Initial browser harness used `http://127.0.0.1:5173`; Identity correctly refused verification because its configured trusted web origin is `http://localhost:5173`. The harness now uses the exact origin and maps localhost to the existing IPv4 runtime, avoiding the other IPv6 listener. No origin rule, certificate validation or device security check was weakened.
2. One immediate Calls-control assertion ran before the asynchronous availability response arrived. Waiting for the actual hidden-control state fixed the test race; remaining cases passed without source changes.
3. Raw failed harness attempts remain in ignored `.tmp/dec31-live-web-first-attempt.log`, `.tmp/dec31-live-web-second-attempt.log` and `.tmp/dec31-live-web-part1.log`. They are not represented as successful runs.
4. A hidden mounted panel can reference its removed tab while excluded from the accessibility tree. No visible unlabeled panel was demonstrated; no speculative accessibility change was made.

## Mentor-review map

No product file was developed or changed during this acceptance session. Existing implementation responsibilities:

| Area | Files / purpose |
| --- | --- |
| V1 | `services/groups/src/policies.ts`, `chat-policy.ts`, `messages.ts`: versioned switch and server enforcement without deleting stored chat; Groups migration 017. |
| V2 | `packages/groups-ui/feature-availability.ts`, `apps/web/features/CircleLayout.tsx`, `apps/mobile/features/shell/PhoneCircleLayout.tsx`: six availability checks and filtered navigation while preserving mounted state. |
| V3 | `services/notifications/src/parent-locks.ts`, Notifications migration 009, shared Family controls and web/mobile preference components: Identity guardian authorization, effective lock/preference enforcement and per-guardian ownership. |
| V4 | Web/admin themes and CircleLayout: responsive presentation, focus and ARIA relationships. |
| F14 | Events `repository.ts`, `polls.ts`, shared event hooks and web/mobile GroupEvents: period selection, ordering and pagination. |
| F15 | Web Inbox, MobileInbox and session-aware tests: initial fetch, read state and stale-account isolation. |
| F16 | Mobile PhoneNotifications and LoginShell: keep handlers mounted while showing registration controls only in notification settings. |

The original task-specific evidence files in the parent directory contain detailed changed-file lists and explanations. Ignored local learning notes were not force-added.

## Cleanup and next action

- User explicitly paused physical testing after intentionally disconnecting the phone. No reconnect, APK rebuild, OS permission action, certificate removal or other security-setting change was attempted after that instruction.
- Every temporary feature policy was restored to its original values through the normal admin API. Audit versions advance normally. Only messages created by these scripts were removed; existing messages, users, muted circles and preferences were preserved. Normal creation/removal can leave corresponding fixture inbox/audit activity; no existing inbox was cleaned or reset.
- Browser contexts/processes created for these checks were closed. Test session credentials stayed in memory; no credential files or certificates were created. Existing runtime grant files and development CA are intentionally retained; removing them would affect the running environment. Phone CA/security cleanup requires the user's confirmation before any change.
- Both original Compose projects remain healthy. Other environments/worktrees are untouched. No optional F17-F19 work was started. No code was pushed to release.
- When the user chooses to resume: obtain the approved artifact identity and DevOps delivery readiness, then perform only the BLOCKED device and human/staging items above. Do not repeat these successful checks without a changed-code reason.

## Publication review

This documentation-only PR preserves acceptance commit `70d5ccf` and adds a readability/status clarification. Published logs were decoded from their original local PowerShell UTF-16 captures to UTF-8 without rerunning tests or changing results. Screenshots contain only seeded local demo records and reserved `.example.test` addresses, not real member contact data. The PR includes only this report, four screenshots, seven selected test logs and two result summaries; no `.tmp` scripts, sessions, credential files, certificates, environment files, APKs or product changes are included.
