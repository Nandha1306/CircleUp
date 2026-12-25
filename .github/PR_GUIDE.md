# Pull request format

Use `type(scope): concise description` for the title, with at most 100 characters
and at least 10 characters in the summary. Allowed types are `feat`, `fix`, `docs`,
`refactor`, `test`, `chore`, `ci`, `build`, `perf` and `revert`. Scope names use
lowercase letters, digits and hyphens. Example:
`feat(media): reserve photo quota in PostgreSQL (MK-03)`.

Use all six sections from the template: Summary, Story and acceptance evidence,
Changes for consumers, Validation, Risks and follow-up, and Review. Fill every
section with meaningful details. HTML guidance comments are ignored by validation.
Unfilled placeholders such as TODO, TBD and "fill this in" fail validation.

Include a `Story:` field with a tracker ID such as MK-03 or the current Stage A
IDs NA-A01, PA-A01, MO-A01 and NI-A01, current CU tracker IDs such as CU-050
and CU-119, or APP user stories such as APP-US-024 (numeric suffixes require
exactly three digits). For repository work outside a feature story, use
`Story: Maintenance: <reason>`. Name the peer reviewer using `Reviewer: @handle`.
Do not claim that a partial story is complete or add an issue-closing reference
unless the issue is fully resolved.

Keep the four Review checkboxes in the template. They may remain unchecked:
format validation checks disclosure, not completion. Explain failed or pending
checks and remaining acceptance work in Validation and Risks and follow-up.
Separate author-reported evidence from independently reproduced results.

CI validates the format when a PR opens, changes commits, reopens, becomes ready,
or has its title/description edited. The `gate` job requires format, code checks
and all configured service image builds to succeed. Semantic accuracy still requires review.

To run CI manually, select the CI workflow and a ref containing this workflow
version, then supply an open PR number. The format job reads current metadata
through the read-only GitHub API; code checks and images check out that PR's merge
ref. A value of 0 checks the selected ref without PR metadata validation.
Manual runs are displayed against the selected workflow ref; checkout logs record
the merge revision tested and the format summary records the PR head at validation.
Automatic PR runs provide the normal merge checks after this CI change is merged
into the base branch.
