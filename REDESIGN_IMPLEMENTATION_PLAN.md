# CircleUp redesign implementation plan

## Delivery agreement

- Source design: `D:/BE/PROJECT/CircleUp/CircleUp full design - updated.pdf` (152 pages).
- Worktree: `D:/BE/PROJECT/CircleUp/redesign`.
- One branch: `feat/full-ui-redesign`, created from fetched `origin/release` at `8894536` on 2026-12-31.
- Preserve other worktrees and the existing uncommitted media-service change.
- Use this plan and the PDF together for implementation. Update this file as each screen is completed, including evidence and limitations. The inventory below is planned scope, not a claim of implementation.
- One PR targeting `release`, only after the redesign is complete and the user explicitly permits opening it. Do not push or open a PR during planning.

## Current phase

The supported UI review is complete: event focus, Admin place preview, web map sizing, payment confirmation/review/history and parent-request panels are implemented. Final regression passed **1,180 tests / 528 skipped**; lint/types, server/web/admin builds and Android Hermes export pass. Connected business verification passed **14 / 1 skipped**, and real public-tile map acceptance passed. Android APK compilation remains fixed. Three screens, remaining metadata/method/date fields and device/external-provider acceptance have explicit limits and owner actions in [status](REDESIGN_STATUS.md) and the [blocker handoff](REDESIGN_BACKEND_HANDOFF.md). No PR has been raised.

## Confirmed decisions from Nandha

1. Admin authentication remains email -> email code -> authenticator. Nandha reports the first two screens are in revised PDF pages 131-132.
2. Regions contain geographic regions only; schools remain under Organisations. Nandha reports the revised Regions screens are on pages 150-151.
3. Saving a region stores its name only through the region catalog endpoint. Age, location and video settings must be saved separately through their existing scoped rule APIs. Track name-save and rule-save outcomes independently; never report both as saved when one fails.
4. Omit Places' "Shown to" field from the UI and request payloads until a backend contract and product decision exist.
5. Data export: user confirmed retaining the current direct-download flow, with surrounding design styling; do not show fictional emailed-link preparation states.
6. Parent approval: user confirmed keeping the existing request flow and accurate copy. No invitation email is sent; do not display sent-email timestamps or resend-email actions.
7. Region call settings: user confirmed the label Calls (audio and video); retain the single combined Calls enabled rule.
8. Offline/legal: user confirmed keeping drafts with manual Send and showing the PDF legal summary. Record full legal documents as missing; do not promise automatic message delivery.
9. Sharing: user confirmed retaining existing durations and stop-on-hide behavior. Keep the current per-platform choices, backend caps and existing explicit native background option; do not add the PDF's longer choices.
10. Arrival alerts: user confirmed notifying eligible unmuted members. Do not add a recipient selector or a new payload field.
11. The requirement to obtain permission before opening the single PR to release remains unchanged.

### Map decisions confirmed

The user approved existing sharing durations and stop-on-hide behavior, and arrival alerts to eligible unmuted members. Presentation, accurate consent copy and automated/browser contract checks are complete. Longer sharing and recipient selection in the PDF are intentionally superseded by this decision. Device acceptance remains unverified.

### Revised PDF verified

The updated source is `D:/BE/PROJECT/CircleUp/CircleUp full design - updated.pdf` (152 pages). Verified admin email, email-code and authenticator on pages 131-133, and geographic Regions on pages 150-151. The prior design is superseded. Member sections through page 130 retain their page references. All previous admin references after page 130 move forward by two pages; the admin state matrix is page 152. Implementation is in progress on the existing branch.

Ask about further design ambiguities before implementing affected behavior. Numeric examples, people, dates, amounts and policy limits are illustrations; use live responses and existing service policies rather than hardcoding them.

## Existing architecture and implementation targets

- Web entry: `apps/web/RealtimeMemberApp.tsx`; shell/theme: `apps/web/theme.css`, `member.css`, `features/CircleLayout.tsx`; feature views under `apps/web/features/`.
- Mobile: existing native authentication under `apps/mobile/features/auth/`, shell under `apps/mobile/features/shell/`, native feature adapters under `apps/mobile/features/`.
- Admin: `apps/admin/src.tsx`, `apps/admin/theme.css`, and `apps/admin/features/`; shared authenticated workspace in `packages/browser/`.
- Reuse shared controllers and API clients in `packages/*-ui`. Preserve authentication, membership checks, guardian consent, feature policies, cancellation and stale-session protection.
- Admin already exposes rules, reports, users, groups, dashboard, teachers, places, organisations and audit. Region catalog support exists server-side; verify contracts and scoped policy behavior before adding its UI.
- Keep existing supported actions reachable when the PDF omits them. Record omissions rather than silently deleting behavior.

## Implementation sequence

1. **Design audit and baseline:** finish page-by-page visual mapping; map every screen to its current component, API and state handling. Apply the confirmed decisions above and verify the revised PDF is available. Capture baseline check failures before edits.
2. **Shared visual foundations:** extract the PDF palette, type scale, spacing, borders, rounded cards, input/button states, avatars, icons and scenic illustrations. Reuse PDF assets where feasible. Add responsive web/admin layouts and matching native tokens. Preserve visible keyboard focus, contrast, labels and reduced-motion behavior.
3. **Authentication:** implement email, code, registration, parent request/waiting and phone verification views using existing controllers. Preserve retry/resend timers and real policy-driven errors. Separate forms only when the API supports the transition; report unsupported transitions.
4. **Member navigation and circles:** sidebar, circle header and tabs, native bottom navigation, circle list/create/invite, membership requests/settings and destructive confirmations.
5. **Today and events:** scenic live next-event summary, timeline and RSVP; list/create/details/edit/cancel/conflict states. No fictional participants or live map positions.
6. **Chat and polls:** chat layout, composer, attachments/progress, deletion/actions, seen/typing; poll creation/voting/results and event-from-winner actions where supported.
7. **Photos:** folders, creation, folder contents, upload queue/progress and photo viewer/actions, retaining existing storage checks and permissions.
8. **Money:** balances, detail/edit/delete, settlement/receipt confirmation, reminders, parent request, equal/amount/percent split views. Preserve minor-unit calculations and participant constraints.
9. **Map and calls:** map/share/pin/arrival, incoming/active/ended/full calls, permission and reconnect handling. Verify on supported hardware; do not claim device checks from mocks.
10. **Account and safety:** inbox/settings/profile/export/deletion/report/block/suspension/warning/permissions/offline/legal views; preserve backend retention and moderation rules.
11. **Family and classes:** linking/approval, family overview/payment/settings, class creation/roster/cost split and teacher/student map; handover initiation/wait/accept.
12. **Admin:** navigation, rules and preview, publication confirmation/history, dashboard, reports/review, users/groups/details, teachers/places/organisations forms, regions and audit/export. Verify policy changes are saved through current service APIs; do not imply cross-service atomic publication if unsupported.
13. **Regression and delivery:** review all inventory rows and state matrices, update affected learning guides and indexes, collect test evidence and prepare final status. Recheck release divergence before delivery; resolve safely on this same branch. Ask for permission only when the single PR is ready to open.

## Screen acceptance criteria

- Inspect the exact PDF page and corresponding phone/web state pages before changing the screen.
- Match layout, hierarchy, navigation, dialogs, primary/secondary actions and responsive behavior with real data.
- Exercise the complete action, not just the visible form: validation, submit, successful refresh and recoverable error.
- Cover applicable loading, empty, error, feature-off, membership-loss, permission and concurrent-edit states.
- No placeholder action that claims success; unsupported actions must be recorded with a concrete API/design blocker.
- Check keyboard navigation, focus return from dialogs, accessible names, native touch targets and narrow-width overflow.
- Add focused behavior tests for changed flows; avoid tests that merely repeat styles or implementation details.
- Update matching learning material under `learning/`, with actual code excerpts and verified behavior as required by `AGENTS.md`.

## Screen inventory

Web page references below identify individual screens. Each member row also includes the corresponding native design in its section's phone pages. Status is tracked separately by platform when work begins; no row is complete until its applicable states have been reviewed.

| Screen | PDF page | Platforms | Status |
| --- | --- | --- | --- |
| 1.1 Enter email | 4 | Web + mobile | Web implemented; format validation + fixture browser pass. Native visual update; device check pending. |
| 1.2 Enter code | 5 | Web + mobile | Web implemented; six-digit validation/resend + fixture browser pass. Native visual update; device check pending. |
| 1.3 New account | 6 | Web + mobile | Partial: separate browser details stage, date picker and consent; native form retained. Public region dropdown API absent; device check pending. |
| 1.4 Ask a parent | 7 | Web + mobile | Web implemented with confirmed no-email copy; fixture request/cancel pass. Native visual wrapper; device check pending. |
| 1.5 Waiting for approval | 8 | Web + mobile | Web implemented with actual pending state, approval check and cancel. Native visual wrapper; device check pending. |
| 1.6 Verify phone | 9 | Web + mobile | Blocked: no Identity phone-verification endpoint or SMS delivery contract. |
| 1.7 Wrong code and too many tries | 10 | Web + mobile | Partial: safe invalid/expired-code message and cooldown supported. API does not expose remaining tries/lockout deadline; do not invent PDF examples. |
| Sign in: other states | 12 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 2.1 Your circles | 16 | Web + mobile | Web supported layout + load retry verified in Chrome fixtures. Native scenic cards + list states; device check pending. Cross-circle event summaries are not supplied by the list API. |
| 2.2 New circle | 17 | Web + mobile | Web drawer create/draft/focus verified; native creation retained. Email-roster creation and private links persist. Inline per-person phone roster is unsupported by roster API. |
| 2.3 Invite people | 18 | Web + mobile | Web side drawer and real invite action verified with fixtures; native Sheet added. Actual delivery depends on returned emailStatus; phone shares use existing external apps. |
| 2.4 Invitation | 19 | Web + mobile | Scenic web/native invitation cards use actual groupName and existing accept/decline actions. Chrome fixture acceptance passes. API omits preview roster/inviter/date. |
| 2.5 Members | 20 | Web + mobile | Web/native structured name/role/actions implemented; web fixture verifies per-person removal. Joined dates and location-state fields absent from member API. |
| 2.6 Join requests | 21 | Web + mobile | Dedicated web/native view with existing owner approve/reject; Chrome fixture approval passes. Real-service/device verification pending. |
| 2.7 Circle settings | 22 | Web + mobile | Dedicated web/native settings view with existing rename/join-link actions. Rename Chrome fixture passes. Owner-only-expense switch has no corresponding circle-setting contract. |
| 2.8 Leave circle | 23 | Web + mobile | Existing action now in modal/Sheet confirmation; focused membership tests pass. Real-service/device acceptance pending. |
| 2.9 Remove member | 24 | Web + mobile | Modal/Sheet confirmation implemented; Chrome fixture verifies cancellation makes no write and confirmation makes one removal request. |
| 2.10 Delete circle | 25 | Web + mobile | Explicit Dialog/Sheet confirmation; Chrome fixture deletion and synchronous one-write confirmation test pass. |
| Circles and members: other states | 27 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 3.0 Today | 30 | Web + mobile | Implemented scenic web/native event/RSVP/balance summary and read-only recent chat. Web/native mini-maps reuse authorized ordinary-circle snapshots, clear on hide and filter expired positions. |
| 3.1 Events | 31 | Web + mobile | Web/native lists updated; focused event tests pass; Chrome empty-state checks pass. |
| 3.2 New event | 32 | Web + mobile | Web drawer/native form implemented. Chrome create payload and reminder checks pass. |
| 3.3 Event details | 33 | Web + mobile | Scenic detail, actual RSVP and existing call/notify actions retained; Chrome detail/RSVP passes. |
| 3.4 Edit event | 34 | Web + mobile | Web drawer/native form preserve existing version/time zone. Chrome edit passes. |
| 3.5 Cancel event | 35 | Web + mobile | Explicit web Dialog/native Sheet; Chrome cancellation/Escape checks pass. |
| 3.6 Cancelled event | 36 | Web + mobile | Cancelled state retains prior answers and disables RSVP; Chrome narrow-view check passes. |
| 3.7 Edited by someone else | 37 | Web + mobile | Version conflict safely refuses stale write and asks user to close/reload; Chrome fixture conflict check passes. |
| Today and events: other states | 39 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 4.1 Chat | 43 | Web + mobile | Implemented web/native chat layout, composer and real live messaging; no fictional online/pinned-plan data. |
| 4.2 Delete message | 44 | Web + mobile | Implemented supported web/native message actions with report/delete confirmation. |
| 4.3 Polls | 45 | Web + mobile | Implemented supported web/native poll list, create and result controls; immediate existing vote behavior retained. |
| 4.4 New poll | 46 | Web + mobile | Implemented supported web/native poll create/detail presentation with real options and counts. |
| 4.5 Vote | 47 | Web + mobile | Implemented supported web/native voting/results; identities omitted where counts-only contract. |
| 4.6 Poll result | 48 | Web + mobile | Implemented existing winner-to-event and close controls; backend permissions retained. |
| 4.7 Send a photo | 49 | Web + mobile | Implemented web attachment drawer and native photo Sheet with caption, preview, upload status, retry and close. |
| 4.8 Seen, typing and length | 50 | Web + mobile | Existing actual seen/typing/message-length behavior retained; unavailable precise viewer identities omitted. |
| 4.9 Message actions | 51 | Web + mobile | Implemented existing report/block/delete actions; reports and deletion use Dialog/Sheet confirmation. |
| Chat and polls: other states | 53 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 5.1 Photo folders | 56 | Web + mobile | Implemented web/native folder grid and private covers; quota/count fields unavailable. |
| 5.2 New folder | 57 | Web + mobile | Implemented new-folder web Dialog/native Sheet; browser create failure/retry and stable key verified. |
| 5.3 Inside a folder | 58 | Web + mobile | Implemented web/native folder contents, rename/delete/move/cover actions. |
| 5.4 Uploading | 59 | Web + mobile | Implemented web upload drawer/native upload Sheet with existing progress/retry/cancel controller. |
| 5.5 Photo | 60 | Web + mobile | Implemented private photo viewer/actions; uploader/date metadata unavailable. |
| Photos: other states | 62 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 6.0 Money | 66 | Web + mobile | Implemented web/native balance/payment/history cards with real amounts; gauge decorative. |
| 6.1 Expense details | 67 | Web + mobile | Implemented expense details; web drawer/native detail view; browser fixture passed. |
| 6.2 Edit expense | 68 | Web + mobile | Implemented existing edit form in web drawer/native detail view; existing split validation retained. |
| 6.3 Delete expense | 69 | Web + mobile | Implemented explicit delete/keep state; browser verified cancel causes no write and confirm writes once. |
| 6.4 Mark as settled | 70 | Web + mobile | Implemented centered web confirmation/native Sheet, busy close guard, no-write cancel and explicit failure/retry using the existing settlement payload. Actual browser settlement and recipient confirmation pass. Payment method field requires backend work. |
| 6.5 Confirm received | 71 | Web + mobile | Implemented web review drawer/native Sheet with confirm/reject, current pending state, loaded earlier confirmed receipts and pagination. Failures stay visible for retry. Payment dates/method absent from contract. |
| 6.6 Payment reminder | 72 | Web + mobile | Implemented existing reminder action with real service rate limits/status. |
| 6.7 Ask a parent to pay | 73 | Web + mobile | Implemented request drawer/Sheet with retained recipient/parent/amount state, existing request history, accurate no-parent/error states and busy-close guard. No new eligibility, payment method or delivery behavior. |
| 6.8 Split an expense | 74 | Web + mobile | Implemented equal split form within expense create/edit; draft retained on web drawer close. |
| 6.9 Split by amount | 75 | Web + mobile | Implemented existing exact minor-unit amount split and validation. |
| 6.10 Split by percent | 76 | Web + mobile | Implemented existing percent split and validation; no calculation changes. |
| Money: other states | 78 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 7.0 Map | 81 | Web + mobile | Implemented web map/sidebar and native MapLibre street map with authorized markers, local labels, attribution, expiry, hidden clearing, retry and list/external-map fallback. Native device rendering remains unverified. |
| 7.1 Share location | 82 | Web + mobile | Implemented approved existing durations and stop-on-hide. Web confirmation Dialog and native confirmation preserve permission/privacy; focused and desktop/narrow browser checks pass. |
| 7.2 Pin sent | 83 | Web + mobile | Implemented existing pin confirmation/result and separate expiry; no fabricated success. |
| 7.3 Incoming call | 84 | Web + mobile | Implemented web incoming Dialog with banner retained after Escape; native existing incoming flow styled. Synthetic Chrome verifies audio/video answer, decline and focus. |
| 7.4 Call ended | 85 | Web + mobile | Implemented actual ended/unanswered notice; service does not expose PDF call duration/participant-summary metrics. |
| 7.5 Group call | 86 | Web + mobile | Implemented actual participant tiles and existing call controls/reconnect/end-for-everyone confirmation; no invented imagery/timer. |
| 7.6 Call is full | 87 | Web + mobile | Implemented actual full-call refusal/recovery using controller state. |
| 7.7 Arrival alert | 88 | Web + mobile | Implemented approved eligible/unmuted audience, active-pin consent and revoke; no recipient selector. Stale-pin/permission failure/retry and hide-stop browser checks pass. |
| Map and calls: other states | 90 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 8.1 Notifications | 95 | Web + mobile | Implemented supported web/native inbox/read filters/settings navigation; existing real notification actions retained. |
| 8.2 Notification settings | 96 | Web + mobile | Implemented existing email/push and circle-mute settings, including parent lock/device permission copy. |
| 8.3 Profile | 97 | Web + mobile | Implemented web/native profile surfaces; display-name update only as existing contract permits. |
| 8.4 Download my data | 98 | Web + mobile | Implemented current direct export/download as approved; no emailed-link fiction. |
| 8.5 Delete account | 99 | Web + mobile | Implemented existing account-deletion code/ownership blockers within redesigned account navigation. |
| 8.6 Report | 100 | Web + mobile | Implemented existing chat/photo reports with explicit confirmation and safe result handling. |
| 8.7 Report sent | 101 | Web + mobile | Implemented report success feedback after existing service response; no invented moderation outcome. |
| 8.8 Blocked people | 102 | Web + mobile | Implemented shared web/native blocked-list and unblock; browser failure/retry verified. API supplies IDs only. |
| 8.9 Account suspended | 103 | Web + mobile | Not implemented as dedicated suspension screen: member auth does not expose suspension reason/expiry/status; existing safe sign-in failure retained. |
| 8.10 Warning | 104 | Web + mobile | Not implemented: no member warning/dismissal contract or warning feed; cannot invent a moderation warning. |
| 8.11 Permission denied | 105 | Web + mobile | Implemented existing feature-specific permission refusals/retry; native OS permission acceptance needs device testing. |
| 8.12 Offline | 106 | Web + mobile | Implemented browser/native connectivity notices, manual checking, retained mounted screens and manual Send. Three native lifecycle/race/cleanup checks pass; device acceptance remains unverified. |
| 8.13 Terms and privacy | 107 | Web + mobile | Implemented PDF short summary as approved on web/native; full approved legal documents missing. |
| Account and safety: other states | 109 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 9.1 Parent linking | 114 | Web + mobile | Implemented existing parent linking/request flow in web/native navigation with accurate no-email copy. |
| 9.2 Family | 115 | Web + mobile | Implemented Children/Payments navigation and real child cards on web/native; browser consent/removal checks passed. |
| 9.3 Approve a child | 116 | Web + mobile | Implemented join-review and parent-consent web Dialog/native Sheet, retaining existing approval/decline calls. |
| 9.4 New class | 117 | Web + mobile | Implemented dedicated New class Dialog/Sheet reusing existing teacher-authorized roster creation and recipient preview. Chrome verifies drafts/focus/one POST/retained links/teacher denial; 8 API tests pass including session changes. |
| 9.5 Who joined | 118 | Web + mobile | Implemented actual class roster joined/status counts and re-invitation; no fabricated delivery. |
| 9.6 Split a class cost | 119 | Web + mobile | Implemented existing TeacherSplit controls with live eligible roster and currency. |
| 9.7 Pay a child’s share | 120 | Web + mobile | Implemented existing parent payment approval/decline; payment remains pending recipient confirmation. |
| 9.8 Child settings | 121 | Web + mobile | Implemented child-settings Dialog/Sheet for teacher-location consent and notification locks. |
| 9.9 Remove child from circle | 122 | Web + mobile | Implemented remove/keep confirmation inside child settings; browser verifies cancellation and one confirmed DELETE. |
| 9.10 Hand over to another parent | 123 | Web + mobile | Implemented parent-handover Dialog/Sheet with current authorized request API; fixture checks Escape/focus and correctly shaped request. |
| 9.11 Handover waiting | 124 | Web + mobile | Implemented pending handover panel and existing cancel action; no invented email delivery. |
| 9.12 Accept a handover | 125 | Web + mobile | Implemented existing handover acceptance consent panel with current server authorization. |
| 9.13 Class map, teacher | 126 | Web + mobile | Implemented teacher map with existing authorization and approved sharing behavior; native geographic rendering added, device acceptance pending. |
| 9.14 Class location, student | 127 | Web + mobile | Implemented student-sharing consent/privacy and native geographic canvas using server-authorized data; approved sharing behavior retained, device acceptance pending. |
| Family and classes: other states | 129 | Web + mobile | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |
| 10.0 Admin rules | 130 | Admin | Implemented scoped rule editors; each owning service saves independently with version/reason. |
| 10.1 Admin sign-in | 131-133 | Admin | Implemented: email -> email OTP -> authenticator; shared Shell flow styled for admin |
| 10.2 Dashboard | 134 | Admin | Implemented real aggregate totals/latest activity; call chart series unavailable. |
| 10.3 Rule history | 135 | Admin | Implemented service-specific history/restore navigation; no invented combined atomic history. |
| 10.4 Reports | 136 | Admin | Implemented reports list and existing filters/actions. |
| 10.5 Report review | 137 | Admin | Implemented report review and existing moderation actions. |
| 10.6 Users | 138 | Admin | Implemented user list/moderation; unavailable metadata omitted. |
| 10.7 Groups | 139 | Admin | Implemented group list/moderation; storage metadata unavailable. |
| 10.8 Teachers | 140 | Admin | Implemented existing teacher catalog; school/class metadata unavailable. |
| 10.9 Recommended places | 141 | Admin | Implemented existing place catalog; Shown to intentionally omitted. |
| 10.10 Organisations | 142 | Admin | Implemented: catalog contains schools and clubs only |
| 10.11 Audit history | 143 | Admin | Implemented searchable audit and loaded-page export, labelled accordingly. |
| 10.12 Make rules live | 144 | Admin | Implemented explicit make-live confirmation with per-service results; no atomic publication promise. |
| 10.13 Circle detail | 145 | Admin | Implemented existing group detail actions in Dialog; storage metrics unavailable. |
| 10.14 User detail | 146 | Admin | Implemented existing user detail actions in Dialog; circles/report metadata unavailable. |
| 10.15 Add or edit teacher | 147 | Admin | Implemented existing teacher add/edit Dialog; school/class fields unavailable. |
| 10.16 Add or edit organisation | 148 | Admin | Implemented organisation create/edit Dialog; no invented member count. |
| 10.17 Add or edit place | 149 | Admin | Implemented create/edit Dialog and shared geographic preview from valid existing coordinates, attribution and accessible Maps fallback. Browser verifies no-write cancel/retry and narrow layout. Place type remains unsupported; Shown to omitted. |
| 10.18 Add or edit region | 150 | Admin | Implemented: name-only region endpoint; rule settings stay on Rules |
| 10.19 Regions | 151 | Admin | Implemented: geographic regions separated from organisations |
| Admin portal: other states | 152 | Admin | Supported existing loading/empty/error/disabled states retained; full matrix/backend/device acceptance pending. |

## Phone layouts and state matrices

| Area | Phone layouts | Phone states | Web/admin states |
| --- | --- | --- | --- |
| Sign in | 2-3 | 11 | 12 |
| Circles and members | 13-15 | 26 | 27 |
| Today and events | 28-29 | 38 | 39 |
| Chat and polls | 40-42 | 52 | 53 |
| Photos | 54-55 | 61 | 62 |
| Money | 63-65 | 77 | 78 |
| Map and calls | 79-80 | 89 | 90 |
| Account and safety | 91-94 | 108 | 109 |
| Family and classes | 110-113 | 128 | 129 |
| Admin | Not supplied | Not supplied | 152 |

## Verification plan

- Baseline: install workspace dependencies using the pinned pnpm version and lockfile; run checks and record pre-existing failures.
- During implementation: focused Vitest tests for changed controllers/screens, relevant ESLint and TypeScript checks, contract validation when API integration changes.
- Final automated gate: `pnpm check` (lint, web/server and native types, contracts, tests, production builds). Report skipped infrastructure tests separately.
- Browser evidence: real rendered web/admin at desktop and narrow widths; keyboard/dialog/forms; screenshots compared with corresponding PDF pages. Clearly label mock-server checks.
- Native evidence: available Android build/device or emulator checks for navigation/forms; location, camera/library/upload, notifications and call permissions/recovery. iOS device/simulator checks require a compatible host and must be listed as untested if unavailable.
- Integration: authenticated flows for member/owner/parent/child/teacher/admin where environments and accounts permit. Do not expose credentials in evidence.

## Missing-design register (initial)

- Region list examples show member and policy values, but the catalog API returns only region code and name. The UI does not invent those values; policy settings remain available on the existing Rules page.
- Native admin layouts are not supplied; current scope treats admin as web.
- Audit every existing route and action against the inventory during implementation; list further missing screens with their existing component and proposed treatment.

## Status report maintained for PR review

- **Implemented:** exact screen IDs completed on web, mobile and admin, with verification links.
- **Partly implemented:** exact screen IDs, working actions and remaining behavior.
- **Not implemented:** every remaining screen ID with a specific reason (API gap, unresolved design, environment or other blocker).
- **Missing from the design:** required screens absent from the PDF and the agreed treatment.
- **Testing:** commands and manual flows tested, failures, skipped checks and hardware/infrastructure limitations.

Current results and explicit acceptance limits are in [REDESIGN_STATUS.md](REDESIGN_STATUS.md). The sequential entries below record earlier checks and their follow-ups; use the current status rather than historical running/pending statements. No PR opened.

## Sequential progress log

1. Authentication pass: completed supported web email/code/registration/parent-request/waiting presentation and fixture verification; native presentation updated, hardware verification pending. Phone verification and exact server attempt/deadline details have concrete contract gaps above. Next: circles and membership screens, followed by events.

2. Earlier circles pass (superseded by item 3): web now opens on Your circles, supports a scenic live-data card list and a New circle drawer. Browser fixture verifies create payload, draft retention, Escape close and focus restoration. Existing email-roster creation remains reachable. These subsequent membership/settings/invite/confirmation views are now implemented.

## Admin verification and API limits

Initial admin verification passed focused TypeScript, ESLint, production builds and 20 tests (4 gated cases skipped). Later passes add synthetic authenticated-browser checks and actual MFA/catalog API acceptance, recorded below and in the status report. Remaining absent fields are dashboard call series, user circle/report metadata, group storage, teacher school/class metadata, place type and organisation member counts. The place map preview is now implemented from existing coordinates. Places Shown to is intentionally omitted. Audit export covers loaded pages; rule publishing saves services independently with separate results.

Authentication follow-up: native email -> code -> account details now uses the existing PROFILE_REQUIRED recovery flow rather than asking for signup details before verification. Eight native onboarding controller tests pass; native TypeScript verification is pending the current run. Device testing remains required.

Admin browser follow-up: local Chrome fixture checks passed the email/OTP/TOTP sequence, typed 2-letter region creation, name-only catalog payload, separate versioned region-age rule payload and Places omission. Screenshot inspection corrected development sign-in centering and rounded rectangle buttons. These are fixture checks, not live backend acceptance.

Native environment check: `adb devices -l` returned no attached devices after running outside the sandbox; installed emulator tooling lists no configured AVDs. Native Metro Android export is running as a bundle check, not a device test. No emulator or app installation was performed.

Native bundle verification: Metro reached Hermes compilation, which failed with compiler exit code 6. The failure is being diagnosed; do not report the native production bundle as passing. An export log is being captured under `.tmp/redesign-native-export.log`.

Native production bundle follow-up: the same offline Android Expo export succeeded outside the sandbox, including Hermes bytecode and the bundled landscape PNG. `.tmp/redesign-native/metadata.json` points to the generated Android HBC artifact. The earlier sandboxed compiler exit is an environment limitation; no compiler or app configuration workaround was introduced. Native device execution is still untested.

3. Circles supported layout pass verified: browser fixture covers initial failure/retry, list/create, drawer Escape + focus + drafts, invitation creation, rename, cancelled/confirmed removal and retained roster links. Focused groups/roster/name/membership tests passed 25 and skipped 2 environment-gated cases. Native/web types and focused lint passed. Events is now the active screen group. Dedicated settings/request/delete views were completed in the follow-up; existing actions remain reachable.

4. Events supported web/native UI pass complete; `redesign-events-browser.mjs` passed empty/create/RSVP/edit/version-conflict/cancel/cancelled/narrow-layout checks using synthetic responses. Chat/Polls is active; account Blocked people screen implemented against existing Groups endpoint. Full backend/device verification remains separate.

5. Photos supported web/native layout pass complete. Folder/album browser fixtures passed; sandbox upload hard-link failures are being rechecked in the host full suite. Money real-component browser checks passed detail/edit/delete drawers, Escape, cancel without writes, one confirmed delete and desktop/narrow widths. Family browser fixture passed tabs, teacher-location consent, remove cancel/confirm and narrow width. Focused Classes/Expenses/export checks: 34 passed. Full lint and web/native types passed before the active Map/Calls edits; final regression is running.

6. Full host regression passed: 175 files / 1,157 tests passed, 78 files / 527 tests skipped (environment-gated), zero failures. `OPENSSL_BIN=D:/Git/usr/bin/openssl.exe` resolves certificate-tool discovery; media hard-link tests pass outside the sandbox. Later Today and membership/geographic focused tests passed 18 checks. Incoming-call synthetic Chrome checks passed modal/Escape/focus/audio/video/decline/narrow layout. Web/admin production builds passed with a large-chunk warning; contracts validated 166 paths and 41 event examples. Latest origin/release remains 8894536 after fetch. Native export and final post-Family lint/types/build checks are pending.

7. Family/Classes follow-up complete: child settings, parent/join reviews, handover/pending/acceptance use web Dialog/native Sheet. Dedicated New class reuses the existing roster API with preview, draft retention and retained private links. Chrome tests passed teacher denial and correct one-write creation. Eight Classes API checks pass including account changes before fetch and after response; final TypeScript and lint pass. Offline Android export passed with Hermes bytecode. Generated PDF review images were relocated from `tmp/pdfs` to ignored `.tmp/pdf-review` so they are not delivery changes. Final asset review corrected the Events illustration path before rebuilding.

8. Final browser follow-up: member, Family/handover, New class, Money, incoming calls and Events fixtures all pass. New class was visually checked at 390 px with no horizontal overflow. Expense details now use semantic headings and a prominent real amount on web/native. Final web production build has no unresolved artwork paths; the large-chunk warning remains.

9. Final regression passed after all supported implementation changes: **175 files / 1,163 tests passed; 78 files / 527 tests skipped; zero failures**. Full lint, web/native TypeScript, contracts, server/web/admin builds and offline Android Hermes export pass. The final Events asset-path and New class presentation checks also pass. See [REDESIGN_STATUS.md](REDESIGN_STATUS.md) for delivery status. Two Map questions remain pending; their behavior is not changed without the user's answer. One branch remains in place, with no commit, push or PR.

10. Continued verification: Docker is available. The repository's isolated release integration stack was started on its dedicated loopback ports. Actual signup/guardian/revocation/MFA checks pass. A repeat-run Notifications migration collision was found and corrected in the test fixture with a fresh, owned schema; no application tables are cleared. Connected browser interactions were updated for explicit New circle/Invite/Settings drawers. The connected rerun is in progress.

11. Connected release integration rerun passed **13 tests, 1 skipped, 3 files**. The actual browser used local gateway/provider services for registration, group creation/invitations, live chat and deletion, inbox/read/preferences and profile updates. API/controller checks also verified guardian withdrawal, real membership/media authorization, mobile session reuse, DOB refusal/logout, MFA/regional grants and socket revocation. OTP delivery and object storage use local fixtures. Test tables use a generated owned Notifications schema, cleaned up after the run; existing fixture tables are preserved. The isolated Compose stack was stopped without deleting data or touching the running phone-release stack. Pending Map decisions and device/external-delivery gaps remain unchanged.

12. Map decisions are now confirmed by the user: existing durations/stop-on-hide and eligible-unmuted arrival recipients. Final Map presentation and consent acceptance checks are in progress. Additional focused PostgreSQL suites passed **60 tests in 6 files**: expense editing/deleting and exact splits, settlement/receipt behavior, parent-payment decisions, teacher-only splits through Groups mTLS, event changes and event/poll pagination. Each suite owns a generated temporary schema in the isolated test database.

13. Final Map consent implementation passed **52 focused tests in 8 files**, lint and full web/native types. Synthetic browser checks passed cancellation/focus, 900-second duration and pin-only arrival payload, stale pin retry, denied permission without write, revocation and stop-on-hide; desktop/narrow images reviewed. Native rechecks destination expiry immediately before starting. Connected real browser offline/manual-Send assertions passed; two parallel runs reported a Valkey command timeout at fixture cleanup, and a sequential isolated rerun passed all 4 cases including cleanup. A bounded check of the remaining native geographic-renderer integration is in progress.

14. Native geographic canvas and Today preview are implemented with pinned MapLibre Native 11.5.2 and the existing OpenFreeMap style. Authorized snapshots, local labels, expiry, hidden/background clearing, loading/retry, fit controls, attribution and list fallback are preserved; no GPS layer is enabled by the renderer. New SDK lifecycle/geometry/preview checks and both TypeScript projects pass. Android prebuild and Hermes export passed. Native Java/Kotlin compiled; C++ hit Windows' 274-character generated source path. A short self-contained pnpm store now reduces that path to 244 characters without version changes or system policy changes, and the APK is rebuilding. Navigation tests now mock the native bridge explicitly; actual renderer behavior has separate tests. Final regression is running after those corrections.

15. Native Today preview and shared-places visibility/expiry checks are complete. Four existing navigation suites needed a native renderer mock for their Node-only harness; 35 focused checks now pass, including hidden list state and the dedicated renderer tests. The Android build uses a self-contained short pnpm store under node_modules/.p (244-character codegen path) to preserve Docker COPY behavior. A Kotlin compiler-daemon classloading error after relinking is being retried using the documented per-build in-process compiler mode. No package versions changed during relinking. Final regression and bundle checks are running.

16. Final supported-scope verification complete: **178 files / 1,171 tests passed; 78 files / 527 tests skipped; zero failures**. Full lint, web/native TypeScript, contracts (166 paths / 41 event examples), server/web/admin production builds and the cleared-cache Android Hermes export pass. The Android debug build compiled app/MapLibre Java/Kotlin and began app C++; Expo Modules Core then failed because Ninja's build.ninja remained dirty after 100 regeneration attempts. No APK or device acceptance is claimed. The exact result and outstanding backend/API gaps are in the status report. Docker Desktop's engine was unavailable during final Compose cleanup, so no unrelated stack was touched. One branch remains, with no commit, push or PR.

17. Android build follow-up fixed the native failure: diagnostics isolated an existing 247-character normalized dependency that old Ninja treated as missing through a 260-character unresolved path. Installed Google's checksum-verified CMake 3.31.6 SDK archive with Ninja 1.12.1 beside the old toolchain. A Windows-only prebuild plugin selects this version, preserves explicit project overrides and leaves other hosts unchanged; no global policy or dependency-source edits. Prebuild and the final ARM64 debug build without a command-line CMake override pass (2m 13s), as do signature verification and package/native-module/permission checks. The debug APK requires Metro; no device or emulator is available.

18. Remaining possible native presentation completed sequentially: **4.7** photo preview/caption Sheet, retained selection/draft on dismiss/failure, progress, retry and preparation cancellation; **8.12** global device-connectivity notice with manual checking, stable mounted screens, unknown/read-failure handling and stale/late callback guards. Final full regression passed **181 files / 1,177 tests**, with **78 files / 527 tests skipped**. A separate final focused run passed **17 checks in 5 files**, including cancellation and queued-resume cleanup; counts overlap the suite. Full lint/types, focused lint/mobile types and the final Android Hermes export pass. Updated matching learning guides and the status report. Remaining work needs backend contracts, external-service acceptance or real devices. No commit, push or PR.

19. Continued sequential review: ten web browser scripts passed, with a fix keeping Event actions mounted so Escape restores focus after cancelling the modal. Native review passed 200 checks in 24 files, types and lint. Admin now previews existing valid place coordinates through the shared browser renderer, with web compatibility exports, accessible fallback/attribution, non-submit retry and restored map zoom icons. Six focused checks, admin browser cancellation/retry/create/edit/390px and web/admin builds passed. Place type remains unsupported; Shown to stays omitted.

20. Expanded actual-service acceptance passed **14 tests / 1 skipped / 3 files** through the maintained release runner. It covers real Event create/RSVP/edit/cancel, Poll create/vote/close, Money create/edit/delete/settle/recipient confirmation/review, and Admin browser email/code/authenticator plus catalog writes and API grant refusals. Fresh owned schemas isolate Events/Expenses/Admin data. A test expectation was corrected for an omitted uncancelled Event field. Public-tile map acceptance initially exposed legacy navigation, then a genuine zero-width grid collision; scoped CSS fixed it. Final real-map acceptance passed consent, denied permission, movement, stop/expiry/revocation, positive map/canvas widths and 390px overflow checks. Fixture GPS/OTP/accounts are explicit; devices remain unverified.

21. Final payment presentation: settlement uses a web confirmation/native Sheet; receipt review uses a drawer/Sheet with current pending state, earlier confirmed receipts and existing pagination; parent requests retain their draft in a panel with busy-close/error/retry handling. Synthetic 503 and linked-parent fixtures verify retained selections, amount, retry key/body, cancelled dismissal without writes and one successful retry. Real connected parent coverage is empty/unlinked; actual linked-parent approval/delivery remains pending. Payment method/date fields are documented contract gaps. Latest full regression **1,180 passed / 528 skipped**, lint/types, server/web/admin builds and current Android Hermes export pass. Temporary owned test services were stopped. The backend handoff lists each remaining owner/action and distinguishes proposed APIs from implemented behavior. One branch, no commit/push/PR.

22. Delivery approval: the user explicitly authorized raising the single review PR to release. Latest fetched origin/release is still 8894536, matching the branch base. Final checks and existing-PR lookup passed. Publish the supported redesign with the backend handoff and acceptance limits; do not merge automatically. Earlier no-PR entries are historical.
