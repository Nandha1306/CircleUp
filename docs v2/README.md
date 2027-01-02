# CircleUp documents

Start here. The code is the final word: if a document and the code disagree, fix the document.

## Read first

1. [Architecture](03-architecture.md): the services, how they talk, how live updates and chat work
2. [Development guide](11-development-guide.md): run the app, add a feature, open a pull request
3. [Status and next steps](13-status-and-next-steps.md): what is built and what is not checked yet
4. [Remaining work](remaining-work/README.md): your own tasks until Thursday 31 December 2026

## Everything else

| Document | Use it to |
| --- | --- |
| [Requirements](01-requirements.md) | See what the project must do and prove |
| [Use cases](02-use-cases.md) | Follow each user journey |
| [Story evidence](07-story-evidence.md) | Find the code and tests of a story |
| [Rules](08-rules.md) | Look up a limit or permission and who checks it |
| [Decisions](09-decisions.md) | Learn why something was built this way |
| [Approved decisions](team-tasks/approved-demo-decisions.md) | See the agreed behaviour of polls and expenses (its dates have passed) |
| [Threats](10-threats.md) | See the security risks and what is still open |
| [Data retention](14-data-retention.md) | See how long data is kept |
| [Staging](12-staging.md) | Know every process, setting and database step a deployment needs |
| [Flows](CircleUp%20-%20Flows.html) | View the main flows as pictures (open it in a browser; written before chat) |

## Contracts

The build and the services read these files, so do not move or rename them.

| File | What it defines |
| --- | --- |
| [openapi.json](openapi.json) | Every public HTTP route, and which service answers it |
| [internal.proto](internal.proto) | Private calls between services (gRPC) |
| [valkey-events.schema.json](valkey-events.schema.json) | Every event a service can publish |

Old schedules, spreadsheets, test records and screenshots were removed on 29 December 2026. They are still in Git history, for example `git show "b9e206e:docs v2/06-task-tracker.md"`.
