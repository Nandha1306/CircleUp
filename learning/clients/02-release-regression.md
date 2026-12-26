# 02 · Release browser regression (CU-127)

[Client index](README.md) · [Previous: UI baseline](ui-baseline.md)

This task checks Mohan's merged client flows together before the final physical-phone pass. It does not add another feature or change the approved expense/poll rules. CU-128 is used for a confirmed client defect found during this testing; do not invent defects to fill that row.

## Before and after

| Before | After |
| --- | --- |
| Each task has its own local gateway acceptance helper, usually at one fixed browser width. | The same success, authorization and retry checks can run at 320, 390 and 1280 CSS pixels. |
| Screenshots are saved independently by each feature. | The regression pass also records width-labelled evidence and checks horizontal overflow. |
| A passed browser check can be confused with phone acceptance. | Each result explicitly records `physicalPhone: false`. |

## Basic control labels and keyboard smoke checks

At each captured state, the helper checks currently rendered, enabled native buttons and form controls for a label from their HTML label, `aria-label`, `aria-labelledby` or button text. Hidden/inert controls are excluded. It does not implement the full accessible-name specification or audit custom widgets, landmarks, contrast and announcements.

The helper focuses a representative control outside the header/navigation, presses Tab without activating it, and verifies that focus moved to a visible control with an outline or shadow. It restores the previous focus and scroll position afterwards. This detects a basic broken Tab/focus path; it is not proof of every tab order, dialog focus trap, custom keyboard interaction or screen-reader flow.

```ts
await page.keyboard.press('Tab');
const outlineVisible = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
const shadowVisible = style.boxShadow !== 'none';
```

`getComputedStyle` provides the browser's applied styles. An outline or shadow alone does not establish full WCAG focus visibility; the check also requires a visible element and movement away from the starting control. Niviya still owns the final design/accessibility review.

Functions executed through Playwright `page.evaluate` run in the browser, separately from the Node test process. Avoid a locally named arrow-function variable inside that callback: the TypeScript runner may emit its Node-side `__name` helper, which is unavailable in the browser. The visibility filter is therefore an inline callback.

## What this pass covers

The initial matrix covers expense edit/delete, payment reminders, teacher splits, parent payment requests, event creation from a poll winner and poll-inbox navigation. It reuses real local gateway, Identity, Groups, PostgreSQL and relevant worker flows. Synthetic accounts and the guarded fake OTP mailbox remain local test fixtures; this is not proof of real email, staging or production delivery.

This is partial CU-127 coverage. It does not replace the media, location/calls, offline/lifecycle, screen-reader, full keyboard-navigation or physical-device acceptance required across the application. Niviya owns final design/accessibility sign-off. Keep Android tasks partial until the phone tests pass.

The existing media browser fixtures can be checked independently:

```sh
node tests/acceptance/album-delete-browser.mjs
node tests/acceptance/folder-cover-browser.mjs
```

Both passed in this regression worktree. Album deletion covered confirmation/cancel, failed deletion, stable-key retry, successful removal and empty state at desktop/phone browser widths. Folder checks covered create retry, move, cover, filtering, rename, clearing, cancellation, delete/unfile and member read-only controls. These are actual styled React screens backed by synthetic HTTP fixtures; they are not Media PostgreSQL, deployed-provider or native-device acceptance.

## Running the matrix

Use Node 24, the locked dependencies, Docker and Chrome. Configure `OPENSSL_BIN` to the locally installed OpenSSL executable on Windows when its path differs from the default. Keep any fixture database URLs in ignored local environment files. Close another local app runtime before starting because these acceptance helpers use fixed local web/gateway ports.

```sh
node scripts/verify-mohan-clients.mjs
node scripts/verify-mohan-clients.mjs --tasks APP-US-032,APP-US-033 --widths 320,1280
```

The full command runs six tasks at three widths, sequentially. Each task starts the existing local app with one acceptance flag, waits for the helper to finish, then stops that run's recorded runtime. It stops at the first failure so a later flow cannot hide an earlier regression. Unrelated worktrees and feature branches remain separate.

```js
const result = await run(['--import', 'tsx', 'scripts/local/app.mts'], {
  ...baseEnv, [tasks[task]]: '1', CU127_VIEWPORT_WIDTH: String(width),
}, log, 240000);
```

`...baseEnv` copies the process settings. `[tasks[task]]` is a computed property name: selecting `APP-US-032` sets `APP_US_032_ACCEPTANCE`. The runner removes other acceptance flags first so only the selected test executes. `240000` bounds each run to four minutes; a timeout fails the case rather than being counted as a pass.

The latest report is `.tmp/cu127/report.json`; a timestamped copy and case logs stay under `.tmp/cu127/runs/`. Screenshots are saved under `.tmp/cu127/evidence/` with the run ID, task, width and state. This preserves a failed attempt when a case is rerun. The runner redacts credential-shaped log values; do not publish local logs without reviewing them. The report records task, viewport, exit/cleanup status and timestamps, without authentication tokens or fixture connection strings.

## Recording evidence

Record the exact release revision, commands, successful cases and failures. A phone-sized browser is still Chrome on the computer. Preserve separate pending items for real-phone permissions, background behavior, network changes and native rendering. Update the Tracker only from verified evidence; do not mark CU-127 or CU-128 Done solely because this matrix passes.

## Verified local results · 26 December 2026

Branch: `test/cu-127-client-regression`, based on release `310e856`. The [sanitized evidence record](../../docs%20v2/evidence/mohan/cu127-browser-regression.json) preserves individual attempts and their timestamps without test-account details or connection strings.

| Flow | 320px | 390px | 1280px |
| --- | --- | --- | --- |
| APP-US-032 expense edit/delete | Passed | Passed | Passed |
| APP-US-035 payment reminders | Passed | Passed | Passed on isolated retry |
| APP-US-034 teacher splits | Passed | Passed | Passed |
| APP-US-033 parent payment requests | Passed | Passed | Passed |
| CU-060 event from poll winner | Passed | Passed | Passed |
| CU-075 poll inbox/exact navigation | Passed | Passed | Passed |

The initial layout matrix has a passing result for all 18 distinct cases, across 20 recorded attempts. The first desktop reminder attempt timed out waiting for the Remind button while the full repository check was running concurrently. Its exact cause was not established. Two later isolated attempts passed without changing product code. Failure screenshots and expense-response status diagnostics were added for recurrence; do not describe this as a confirmed product fix or an entirely clean first run.

Before publication, all 18 cases were run again with the native control-label and representative Tab/focus smoke checks enabled, and all passed. This final run is recorded separately in `finalKeyboardAndLabelRun` in the evidence JSON. An initial attempt with the new helper failed because of the browser `__name` compatibility issue described above; inlining the callback fixed the helper. This was test tooling, not a product-code fix.

The later attempt also verified timestamped report/log/screenshot preservation. Final `pnpm check` passed after those changes: lint, root/mobile TypeScript, contracts, 713 tests passed / 289 fixture-dependent skipped, and server/web/admin builds. The two separate media browser fixtures passed as described above. Every case's local runtime cleanup succeeded. Screenshots and local logs remain under the ignored `.tmp/cu127/` directory for review.

No production application code changed, and no reproducible CU-128 product defect was confirmed. Keep the initial timeout as an observation for later load/network regression. Full keyboard and screen-reader checks, Niviya's visual/accessibility sign-off, real-phone location/calls/lifecycle and deployed-provider acceptance remain pending. CU-127 is therefore still **Partially implemented** as a Tracker task.

Mohan authorized committing, pushing and opening a PR for this automated regression increment. Peer review/merge, Android build/install and device acceptance, final accessibility review and the Tracker spreadsheet update remain separate. S3/DevOps deployment work remains on hold.
