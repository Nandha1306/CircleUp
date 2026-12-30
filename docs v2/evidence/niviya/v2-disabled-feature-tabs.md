# V2 — Hide disabled circle features

Branch: `feat/niviya-v2-hide-disabled`, based on the current `origin/release` merge of `docs/audit-learning-cleanup` plus design PR 163.

## Behavior

One shared hook asks Calls, Groups chat, Events, Expenses, Location and Media for each active circle's availability. Only a successful JSON object with boolean `enabled: false` hides anything. Errors, 404s, missing/invalid values and timed-out requests keep that feature available. Calls and service reads use the current member bearer token with `credentials: omit`.

Web and phone hide disabled tabs and the matching Call button. The open feature returns to Circle if a later refresh says it is off. Web CircleSummary and phone home rows also hide their shortcuts. Polls follows Events because Events owns the policy. The layouts leave feature panels mounted when switching tabs. If Calls turns off during an existing call, its panel remains visible only while connecting or joined, preserving Cancel/Leave/End/Mute controls; Call navigation stays hidden and the panel hides after the activity ends.

Chat uses `/messages/availability`; before V1 is merged, a 404 is an unknown answer and Chat stays visible.

## Verification

- `tests/feature-availability-ui.test.mjs`: 7 focused tests passed. It exercises the helper and actual web/phone layout components with synthetic responses: clear off, null/array/string/missing and 503 cases, a failed refresh, account/circle stale response handling, tab and shortcut hiding, Call hiding, active-tab recovery to Circle, retained panel tree, and existing-call panel visibility until the call ends.
- Local `node .tmp/v2-preview.mjs`: actual CircleLayout browser checks passed for selected-tab recovery and disabled navigation. A synthetic CallController drove the actual shared Calls/CallPanel phase observer: Cancel stayed available while connecting, Leave/Mute while joined, and the panel hid after Leave. The screenshot uses synthetic availability input; no live policy or media delivery is claimed. This is separate from the opt-in `tests/groups-web.test.ts` suite, which is not claimed executed here.
- Focused ESLint on changed source/tests: passed.
- `pnpm typecheck`: passed after the active-call visibility change.
- Full `pnpm check`: pending after the active-call visibility change.
- No live service policy or phone-device test is claimed.

## Screenshot

![Synthetic web CircleLayout with feature tabs disabled; availability props are fixture data, not live service responses.](v2-disabled-feature-tabs-web.png)

## Changed-file inventory

- `apps/mobile/RealtimeMemberApp.tsx`
- `apps/mobile/features/shell/ConnectedGroups.tsx`
- `apps/mobile/features/calls/GroupCalls.tsx`
- `apps/mobile/features/shell/PhoneCircleLayout.tsx`
- `apps/web/RealtimeMemberApp.tsx`
- `apps/web/features/CircleLayout.tsx`
- `apps/web/features/GroupCalls.tsx`
- `apps/web/features/CircleSummary.tsx`
- `docs v2/07-story-evidence.md`
- `docs v2/evidence/niviya/v2-disabled-feature-tabs.md`
- `docs v2/evidence/niviya/v2-disabled-feature-tabs-web.png`
- `packages/groups-ui/Groups.tsx`
- `packages/groups-ui/feature-availability.ts`
- `packages/calls-ui/Calls.tsx`
- `tests/feature-availability-ui.test.mjs`

The beginner lesson is kept locally in ignored `learning/groups/01-hide-disabled-features.md`; it is not force-added.
