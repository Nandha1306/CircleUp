# Release and recovery

## Promote a release

1. Develop on feature branches, open PRs to main and record the peer review and CI gate result.
2. Promote a tested main commit via a PR into release. Use a merge commit for promotions to keep main's commits in release history. Confirm the PR diff contains exactly the intended changes. Resolve any release-only hotfix in main before promoting again.
3. Once release CI passes, create a new annotated version tag on the exact release commit. Record the tag, CI run, tests, and any migration and rollback notes in the GitHub release. Use a fresh version for each release. The stage-a-baseline tag identifies the initial starter.
4. Give the release tag and tested image digests to DevOps for deployment. Retain the previous verified tag and image digests.

## Undo or recover changes

- For a bad change on a shared branch, create a rollback branch from the affected branch and revert the exact change. Use `git revert <commit>` for a single or squash commit. If reverting a merge, inspect its parents first and choose the mainline parent that represents the pre-merge target. Review and test the rollback via PR. Apply the equivalent fix to main if release was affected.
- For an urgent deploy rollback, have DevOps redeploy the previous tested image digest and verify the smoke checks. Check database migration compatibility before redeploying the old application. Tag the corrected release with a new version.
- For a lost branch or commit, find its SHA in an existing clone, a PR or a backup. Run `git switch -c recovery/restored-work <sha>` and push the recovery branch for review. Use `git reflog` to find recent local commits.
- For offline recovery, create a timestamped `git bundle create <backup-file> --all` and run `git bundle verify <backup-file>`. Keep a private copy off the working drive. Recover into a fresh folder with `git clone <backup-file> <new-folder>`. Git bundles include Git history and refs. Keep separate copies of GitHub settings, issues, release assets and deployment data as needed.

## Protect access and history

- Limit admin access to repository maintainers. Give each contributor the least access their work needs and keep GitHub Actions permissions read-only unless a specific publishing job needs more.
- Require passing CI and one independent review on main and release. Dismiss stale approvals, require resolved conversations and block branch deletion and force pushes. Protect version and baseline tags against updates and deletions. Enforce these rules in GitHub where supported by the repository plan.
- If access must be revoked, remove the account's repository access and review its deploy keys, app grants and tokens. Revoke or rotate exposed credentials with their issuer, replace affected GitHub or deployment secrets and audit recent actions. A code revert leaves the original commit in Git history, so credential rotation takes priority.
