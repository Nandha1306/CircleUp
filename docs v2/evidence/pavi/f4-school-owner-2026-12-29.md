# F4 school ownership protection - 29 December 2026

Isolated branch/worktree: `fix/pavi-school-owner`, `.worktrees/pavi-school-owner`.
Base: `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`
(`origin/docs/audit-learning-cleanup`). No release PR until N1 merges.

Implemented only the approved F4 paths:

- `actions.ts`/`registerActions`: ownership transfer on a school circle returns
  403 after ordinary membership/owner authorization and before changing roles.
- `joining.ts`/`LockedGroup`: exposes the existing `is_school` field.
- `erasure.ts`/`leaveCircle`: school owner erasure selects no successor, follows
  the existing disable-circle path and emits the existing membership departure.
  Ordinary circles retain transfer/oldest-member succession.
- No new migration, public API, private RPC, feature or Identity implementation.

Verification: `tests/school-owner-db.test.ts` **4/4 passed** with synthetic
teacher/adult/teen accounts and real PostgreSQL. It checks denied class transfer,
unchanged owner/revision, ordinary transfer, disabled class/no student promotion,
ordinary succession, repeated erasure and non-owner erasure. Existing dependencies
were reused; an initial missing workspace dependency link was corrected before
the passing run. No package download or running environment change was required.

The existing Groups account-erasure regression also **passed**: one affected
test executed, nine unrelated tests skipped (`tests/account-deletion-db.test.ts`,
filter `groups: hands over owned circles`). Focused ESLint and server
`tsc --noEmit` **passed**. No physical-device or new browser acceptance claimed.

CI explicitly provisions a disposable test database and executes this suite;
hosted CI/reviewer approval remain pending publication. Local source walkthrough:
`learning/groups/01-school-ownership.md` (ignored, not committed).
