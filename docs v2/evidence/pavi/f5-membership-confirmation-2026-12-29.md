# F5 membership confirmations - 29 December 2026

Implemented on `fix/pavi-membership-confirmation`, isolated worktree
`.worktrees/pavi-membership-confirmation`, base
`fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`.

`packages/groups-ui/Groups.tsx` reuses the inline Line/Button confirmation pattern
from `CircleOwner`'s Delete circle. Remove, Transfer and Leave first display the
specific consequence and target. Cancel changes local state only. Confirm sends
the existing endpoint and payload, with an immediate `acting` ref protecting the
confirmed mutation against same-frame duplicate taps. The existing `run` wrapper
and external navigation behavior remain unchanged. Busy disables controls;
failure preserves the prompt and uses existing status feedback. Changing circles
clears the pending action. No server authorization, API, event or migration changed.

`tests/membership-confirmation.test.mjs`: **4/4 PASS**, exercising shared web and
phone control configurations with synthetic accounts and mocked transport:
cancellation/no mutation for all three actions; confirmed method/target/payload;
same-frame repeated taps/one request; loading-disabled controls; failed leave,
visible failure, then successful retry/return to circle list. These are component
simulations, not live browser or physical Android acceptance.

`pnpm lint`, `pnpm typecheck` (server and mobile), and `pnpm build` passed.
The existing Vite large-chunk warning remains. No runtime, database, container,
volume or APK was created or changed. Existing completed worktrees were preserved.

N1 is still absent from release `c0b961d824e51806f43cf753bbdac114ca105fef`, so
PR publication, hosted CI and independent review remain pending. Local ignored
study notes: `learning/groups/03-membership-confirmation.md`; no force-add.

## Recovery and release compatibility - 30 December

N1 merged in PR #163. Publication branch
`fix/pavi-membership-confirmation-release` is based on release
`03bbf674a87ddc6caa3ac8bcaad70cb439486fd2`; the original worktree/commits remain
unchanged. The state-declaration overlap was resolved by preserving N1's removed
circle/block confirmation state and F5's separate membership confirmation state.
The resulting diff contains only F5 behavior. Release-based verification:
**4/4** confirmation tests, focused lint, root/mobile type checks **PASS**.
No full-suite repeat, live mutation or physical-device acceptance was needed.
