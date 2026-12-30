# V4 — Web and admin design and accessibility

## Implemented

- Circle feature CSS now uses the established navy, grey, yellow, blue and muted text palette. Chat keeps error red and uses navy for the timestamp on the yellow own-message bubble.
- CircleLayout tabs support Arrow Left/Right, Home and End, move DOM focus, and use a single tab stop. Each tab references its matching, uniquely identified panel. The Call panel remains a named region controlled by the existing Start call button; it is not presented as a tab.
- Web and admin themes constrain forms and feature panels to their parent width. No table wrapper was needed in the four named admin pages because none of those pages renders an HTML table.
- Profile, Preferences, Family, Classes, guardian links, SignIn, Dashboard, Organizations, Places and Teachers use the existing shared theme selectors; no extra per-screen redesign was needed after inspection.

## Verification

- Parent's real-browser fixture passed actual CircleLayout keyboard navigation (Arrow Right, Home and End), visible focus, Call fallback, matched tab/panel ARIA IDs and no horizontal page overflow at 390px and 1280px.
- The fixture checked text contrast across 10 web scenes and 4 admin scenes at both widths. The own-message timestamp needed navy text on the yellow bubble; all checked text passed after that correction.
- It also opened actual Profile, Preferences, Family, Classes, Parent Linking, Member SignIn and admin Dashboard, Organizations, Places and Teachers components. Browser APIs and session data were synthetic fixtures, not live member/admin data. No human screen-reader, deployed admin, phone or production check was run.
- `pnpm typecheck` passed. Focused ESLint for `CircleLayout.tsx` passed. `git diff --check` passed. Focused Vitest UI suites: 81 passed; 1 opt-in real-services test was skipped (`tests/calls-web.test.ts`, requires `CALLS_WEB_TEST=1`).
- Final full `pnpm check` exited0: lint, both typechecks, contracts and production builds passed. **144 files passed/67 skipped;933 tests passed/449 skipped**. Skips are not passes. Combined integration keyboard/availability UI also passed82 tests plus16 disposable DB cases; its final full check is separately pending.

## Screenshots

![Actual CircleLayout with a long synthetic chat message at narrow width; browser fixture data, not a live account.](v4-chat-narrow-web.png)

![Actual admin Teachers page after a synthetic load; this does not represent a live admin account.](v4-admin-narrow-web.png)

## Inspected and changed paths

- `apps/web/features/CircleLayout.tsx` — keyboard and tab/panel relationships.
- `apps/web/features/group-chat.css`, `apps/web/features/group-events.css`, `apps/web/features/group-polls.css`, `packages/calls-ui/calls.css` — existing web feature colors and focus treatment.
- `apps/web/theme.css`, `apps/admin/theme.css` — shared palette and narrow-width constraints.
- Inspected without editing: `apps/web/features/MemberProfile.tsx`, `apps/web/features/notifications/Preferences.tsx`, `packages/groups-ui/Family.tsx`, `packages/groups-ui/Classes.tsx`, `packages/member-ui/guardians.tsx`, `packages/member-ui/SignIn.tsx`, and admin Dashboard, Organizations, Places and Teachers.
