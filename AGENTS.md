# Project guidance

## Explain code for learning and maintenance

- Include relevant comments in new and changed code so Nandha can understand and modify it independently.
- Explain each meaningful function or block's purpose, important implementation decisions, assumptions and non-obvious behavior.
- Explain configuration settings that affect routing, security, deployment or service communication.
- Keep comments concise and accurate. Avoid comments that simply repeat clear code.
- Update related comments when changing behavior.

## Document each feature or setup

- Create or update a README for each feature, service, tool or setup being worked on. Related files can share one README in their common directory.
- Explain the purpose, request or data flow, important files and functions, prerequisites, configuration and commands.
- Describe how to run and verify the work, common failures and how to change or extend it.
- Record design choices and relevant trade-offs in plain language with concrete project examples.
- State what has been verified and any remaining limitations.
- Link relevant guides from the project README so they are easy to find.

## Feature branches and study notes

- Implement features and related documentation on feature branches; never commit feature work directly to main.
- Keep unrelated stories on separate feature branches. Sync an existing PR branch without rewriting its history.
- For each feature increment, create or update a short STUDY.md beside its README. Explain what changed, how the request/data flow works, which files changed, how it was tested and what remains pending.
- Agent pushes and PR creation, updates or submitted reviews require the user's explicit permission. Read-only PR verification and local commits do not authorize those remote actions.
