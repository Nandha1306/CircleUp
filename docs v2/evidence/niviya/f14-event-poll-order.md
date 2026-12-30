# F14 — Event and poll ordering

## Implemented

- Event lists default to upcoming events, sorted by start time and ID ascending. `period=past` lists past events in descending order.
- Changing period starts a fresh request and cursor sequence; outstanding reads are aborted and old rows are cleared.
- Poll lists now start with newest creation time and ID and paginate toward older polls.
- No database migration or stored data change is needed.

## Verification

- `services/events/src/repository.test.ts`: 19/19 passed; existing event repository coverage used a disposable PostgreSQL schema.
- `services/events/src/polls.test.ts`: 13/13 passed after updating its microsecond cursor expectation to newest first.
- `tests/events-order-db.test.ts`: 2/2 passed against synthetic data in a disposable PostgreSQL schema. Each 31-row fixture shares one fixed base timestamp and includes equal offsets and microsecond-separated values; traversal checks every row once in expected order.
- Focused API/UI/route suites: 46/46 passed across five files, including the Polls route suite (15/15). Total selected run: 8 files, 80 tests passed, none skipped.
- Focused ESLint and `pnpm contracts` passed; `pnpm typecheck` passed.
- Parent's actual GroupEvents browser preview passed Upcoming → Past → Upcoming with a synthetic API. The screenshot is a UI fixture, not a live service test.
- Final full `pnpm check`: exit 0 with `EVENTS_DB_TEST=1` and the disposable Events URL. Lint, both typechecks, contracts and server/web/admin production builds passed. **150 files passed / 63 skipped; 997 tests passed / 393 skipped**. Skips are not passes; unrelated opt-in database, deployed-browser and provider checks remain unverified locally. Latest release fetched before submission remained `03bbf67`.

## Screenshot

![Actual GroupEvents screen with the Past option selected; API replies are synthetic fixture data.](f14-past-events-web.png)

## Changed files

- `services/events/src/repository.ts`, `services/events/src/routes.ts`: upcoming/past filter and order, plus query validation.
- `services/events/src/polls.ts`: newest-first poll order and older-page cursor.
- `packages/events-ui/api.ts`, `packages/events-ui/useEvents.ts`: period query, cancellation and reset behavior.
- `apps/web/features/GroupEvents.tsx`, `apps/mobile/features/GroupEvents.tsx`: period controls on both clients.
- `docs v2/openapi.json`, `services/events/README.md`: API and local usage documentation.
- `tests/events-order-db.test.ts`, `tests/events-period-routes.test.ts`, `tests/events-ui.test.ts`, `tests/event-edit-ui.test.ts`, `tests/event-web-screen.test.ts`, `services/events/src/polls.test.ts`: regression coverage.
- `learning/events/README.md`, `learning/events/01-event-poll-order.md`: ignored local beginner lesson, not committed.
