# Data retention

For team members and demo reviewers: how long CircleUp keeps data. Read from the code on 31 December 2026. It was not tested on a deployed system.

## What the code does today

| Data | Kept until | Where |
| --- | --- | --- |
| Live positions | The share stops or the position expires | [Location](../services/location/src/routes.ts) |
| Saved pins | They expire | [Location](../services/location/src/routes.ts) |
| Call ring records for phone push | 1 day | [call push](../services/notifications/src/call-push.ts) |
| Sign-in: access token and refresh session | 15 minutes and 30 days | [tokens](../services/identity/src/sessions/tokens.ts) |
| Unfinished photo upload slot | 15 minutes | [reservations](../services/media/src/reservations.ts) |
| Live update replay | 15 minutes | [replay](../services/realtime/src/replay.ts) |
| Account and the member's data | 7 days after the member asks for deletion; then each service erases it | [deletions](../services/identity/src/deletions.ts) |

## No automatic end

Chat messages, chat photos, album photos, events, polls, expenses, payments, inbox notices, reports and audit entries stay until a person deletes them or the account is deleted. Some records, such as the money ledger and audit entries, can stay after account deletion.

Backups and copies held by email, push or storage providers are not covered here.

## Proposed, not built

The team still has to choose a period for each item under "No automatic end", and then add a cleanup job. Nothing deletes old data by age today except the rows in the table above.
