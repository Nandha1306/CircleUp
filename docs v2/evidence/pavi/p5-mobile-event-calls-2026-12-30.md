# P5 recovery and mobile event calls - 30 December 2026

Original isolated branch/worktree: `feat/pavi-mobile-event-calls`,
`.worktrees/pavi-mobile-event-calls`; base `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`.
Implementation was preserved uncommitted when the approval-review usage limit
interrupted the session. No partial change was discarded or restarted.

Implemented audio/video actions through shared `useEvents.startCall`; accepted
calls reuse the phone answer context, actual circle Call-tab selector and native
controller handoff. Connecting/active/outstanding-answer states disable buttons;
cancelled events hide them. The call-specific FEATURE_DISABLED sentence does not
change other event errors. Server authorization/contracts/media are unchanged.

## Existing evidence recovered, not repeated wholesale

- New shared event-hook cases: audio/video accepted once despite duplicate presses;
  409 active call and 403 disabled/access-denied responses do not navigate.
  **Five distinct cases passed across focused runs.** Initial fixture mistakes
  used HTTP 200 instead of required 201 and assumed different feedback wording;
  corrected without weakening production behavior.
- `mobile-event-calls.test.mjs`: **5/5 passed**, synthetic native controls/context,
  actual Call-tab selection/controller handoff and active state publication.
  Initial JSX in an mjs fixture was corrected to createElement before the pass.
- `events-calls.test.ts` CALLS_DISABLED case: **1 passed**, 7 unrelated cases
  skipped. Confirms the actual generic-denial mapping in the existing adapter.
- `phone-ringing.test.mjs`: **5/5 passed**. Lint and server/mobile type checks passed.
- Saved bounded full suite `.tmp/p5-full-suite.json`: **934 passed, 2 failed,
  449 skipped**, 1385 total. This remains a failed historical run. Failures:
  `admin-photo-rpc.test.ts` (saved error STACK_TRACE_ERROR; cause unconfirmed),
  and `browser-render.test.ts` (Vite denied a worker file under the shared
  dependency junction). The chained contracts/build did not run after that failure.
  Recovery retries only the failures with correctly isolated dependencies; no
  new all-green full suite is claimed from the old evidence.

## Release compatibility and limitations

N1 merged as PR #163 at `03bbf674a87ddc6caa3ac8bcaad70cb439486fd2` after the
original implementation. Its incoming-call audioOnly behavior must be retained
when preparing the separate release-based publication branch. Original commits,
worktrees and ignored study material remain intact.

Calls disabled currently becomes generic ACCESS_DENIED in the existing Events
adapter. The client fails closed. A distinct disabled-call response is an owner
handoff to Nandha, not an unauthorized backend change. No APK build, real media,
physical-phone or public network acceptance has been performed for P5.

## P4 independent check

Existing `invite-share.test.ts` **9/9** and `invite-link.test.ts` **5/5 passed**
on 29 December. Code inspection confirms normalized phone input creates a link
and offers the owner's SMS/WhatsApp app with the message ready. No rewrite,
provider delivery, phone verification or real message send was added. The known
link-possession/expiry limit remains; phone verification is not claimed.

No migration, database/container/volume change or production Arrival setting was
needed. Local ignored study guide: `learning/mobile/02-event-calls.md`.

## Release-based publication verification, 30 December

Publication branch: `feat/pavi-mobile-event-calls-release`, based on release
`03bbf674a87ddc6caa3ac8bcaad70cb439486fd2`. Original implementation commit
`1ab7a86` remains on its unchanged isolated branch. The release adapter now uses
`openCall(call: Answering)` for incoming calls, preserving N1's `audioOnly`
metadata. Event starts adapt their group/call IDs through `joinStarted`.

Actual release-based results:

- `mobile-event-calls.test.mjs`, `event-edit-ui.test.ts`, `events-calls.test.ts`,
  `phone-ringing.test.mjs`: **30/30 PASS**, bounded to one worker. The six native
  SDK simulations include incoming calls with and without `audioOnly`.
- Focused lint and `pnpm typecheck`: **PASS**.
- Only the two previously failed files were retried using isolated, offline
  installed dependencies: `admin-photo-rpc.test.ts`, `browser-render.test.ts`:
  **9/9 PASS**. No source changes were made to those files. This does not replace
  the historical failed full-suite result or establish its first failure's cause.

These are automated synthetic tests, not physical-device/media acceptance.
