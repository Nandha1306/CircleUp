# Member web responsive fix

Base: release `9e6f2857d6078261546eb7bba7bea446b25f83d5`.
Branch: `fix/niviya-member-responsive`.

Screenshots use the actual Workspace, CircleLayout and CircleSummary components with synthetic circle/member/event data and the production stylesheets. External requests (including Google Fonts) are blocked for repeatable, private fixture captures. These are browser layout checks, not live API or physical-device acceptance tests.

| Viewport (height 800) | Circle before | Circle after | Navigation height before / after | Tabs before / after |
| --- | --- | --- | --- | --- |
| 360 | [Before](before-360.png) | [After](after-360.png) | 284.5 / 211 px | 341.5 / 44 px |
| 390 | [Before](before-390.png) | [After](after-390.png) | 284.5 / 211 px | 298.3 / 44 px |
| 768 | [Before](before-768.png) | [After](after-768.png) | Full-height sidebar retained | 341.5 / 44 px |
| 1280 | [Before](before-1280.png) | [After](after-1280.png) | 954 / 954 px | 82.4 / 82.4 px |

Members: [360 before](before-360-members.png), [360 after](after-360-members.png). Matching Members captures for 390, 768 and 1280 are in this directory.

Verified in headless Edge at each width:
- No document horizontal overflow; title has its own row through 768 px; mobile sign-in header is 52 px high.
- Narrow feature tabs stay in one horizontal scroll row. End/Home/ArrowRight select the correct tabs, including skipping disabled Chat. Existing tab ARIA and panel relationships are unchanged.
- Mobile RSVP controls have at least 44 px height and at least 8 px separation; circle labels wrap at word boundaries. Desktop layout is unchanged.

Commands and results:
- `pnpm exec vitest run tests/feature-availability-ui.test.mjs tests/design-gaps.test.ts`: 2 files, 12 tests passed; none skipped.
- `pnpm typecheck`: passed, including mobile TypeScript.
- `pnpm exec vite build apps/web`: passed. Existing large-chunk warning remains.
- `git diff --check`: passed.

The browser harness and measurements are saved locally in `.tmp/responsive-preview.{tsx,mjs}` and `.tmp/{before,after}-measurements.json`. The matching local lesson is `learning/web/01-member-responsive-layout.md` (ignored by repository policy; not force-added).

Remaining acceptance: check the merged build on the actual phone/browser with production fonts. No backend, authentication, feature flags, containers or databases were changed. The full integration suite was deliberately not rerun for this CSS-only fix.
