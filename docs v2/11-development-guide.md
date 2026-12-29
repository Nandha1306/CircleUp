# Development guide

For the CircleUp developers: how to run the app, add a feature and get it merged.

## Set up

You need Node 24, pnpm 10.28.2 and Docker running.

```sh
git checkout release
git pull
pnpm install --frozen-lockfile
pnpm local:up        # wait for LOCAL_APP_READY
```

| Page | Address |
| --- | --- |
| Dashboard with sign-in codes and the admin code | http://localhost:5175 |
| Member app | http://localhost:5173 |
| Admin site | http://localhost:5174 |

Demo accounts: `nandha.demo@example.test` (also admin), `pavi.demo@example.test`, `mohan.demo@example.test`. Enter an email in the member app and read its code on the dashboard.

Stop everything with `pnpm local:down`. The local certificates last one day, so restart the app each morning. For the phone app, see its [guide](../apps/mobile/README.md).

`pnpm local:up` runs every service and worker in one process group. A deployment runs them separately; see [Staging](12-staging.md).

## Where the code is

| Folder | What is inside |
| --- | --- |
| `services/<name>/src` | One backend service: `server.ts` starts it, `routes.ts` holds its routes |
| `services/<name>/migrations` | Its database changes, in number order |
| `packages/<area>-ui` | Logic and components shared by web and phone |
| `packages/member-auth` | Login checks used by every service |
| `packages/events` | Outbox, streams and worker loop |
| `packages/realtime-client` | Live connection used by both apps |
| `apps/web`, `apps/admin`, `apps/mobile` | The three apps |
| `tests` | Tests that cross folders. Some also sit next to the code |
| `scripts/local` | The local app and its dashboard |
| `docs v2` | These documents and the three contract files |

## Add a feature, step by step

Chat is a small, complete example. Each step links to its chat version.

1. **Database.** Add the next numbered file in the service's `migrations` folder. Never edit an old one: it may already have run. Example: [016_chat.sql](../services/groups/migrations/016_chat.sql).
2. **Contract.** Add the route to [openapi.json](openapi.json). `x-upstream-port` tells the gateway which service answers. Add a new event to [valkey-events.schema.json](valkey-events.schema.json).
3. **Route.** Check membership or ownership first, validate the input with a schema, and write the change and its event in one transaction. Example: [messages.ts](../services/groups/src/messages.ts).
4. **Event.** Save it to the service's outbox in the same transaction. Example: [activity-events.ts](../services/groups/src/activity-events.ts).
5. **Live update.** To refresh open screens, map the event in [group.ts](../packages/events/group.ts). Reuse `snapshot.changed` if you can: a new signal needs a new phone build.
6. **Shared logic.** Put the API client and the hook in a `packages/*-ui` folder. Example: [chat-ui](../packages/chat-ui).
7. **Screens.** Build web and phone. Include loading, empty, error and "no longer a member".
8. **Personal data.** If you store something a member wrote, add it to "Download my data" and to account deletion.
9. **Tests.** Cover success, refusal (not a member, wrong role) and a repeated request. Example: [group-chat-db.test.ts](../tests/group-chat-db.test.ts).
10. **Documents.** Update [Rules](08-rules.md) for a new limit, [Staging](12-staging.md) for a new process or setting, and [Status](13-status-and-next-steps.md).

A new worker also needs a line in the service's Dockerfile and in [app.mts](../scripts/local/app.mts). Otherwise it works on your computer and is missing in staging.

## Check your work

| Command | What it checks |
| --- | --- |
| `pnpm lint` | Code style and common mistakes |
| `pnpm typecheck` | Types, in all apps |
| `pnpm contracts` | The three contract files |
| `pnpm exec vitest run tests/chat-ui.test.ts` | One test file. Use this while you work |
| `pnpm check` | All of the above, every unit test and the build. Run it once before a pull request |
| `pnpm integration:verify` | Whole journeys in a browser with real databases. Needs Docker |

Many `*-db.test.ts` files are **skipped** unless a test database address is set, so a green `pnpm test` does not prove them. [ci.yml](../.github/workflows/ci.yml) shows the address each one needs.

## Branches and pull requests

- Branch from `release`: `feat/`, `fix/`, `docs/`, `refactor/` or `test/`.
- Open the pull request to **`release`**, not `main`. One feature per pull request, in several small commits.
- Follow the [pull request format](../.github/PR_GUIDE.md); CI checks it.
- Say what you tested and what you did not.
- Never commit keys, passwords, codes or real people's data. `.env*.local` files stay on your computer.

## Code style

- Put a short comment above each function that says why it exists.
- Mark a known limit with `shortcut: <the limit>, <when to improve it>`.
- Use what is already in `packages/` before you write something new or add a dependency.

## Common problems

| Problem | Try |
| --- | --- |
| Certificate or 503 errors after a day | `pnpm local:down`, then `pnpm local:up` |
| A route works directly but gives 404 through the gateway | Add it to `openapi.json` with the right `x-upstream-port`, then restart |
| The change is saved, but other screens do not update | Check that the event is in the outbox, the schema and `group.ts` |
| An inbox notice is missing | Look at the worker status on the dashboard, then at blocks and notification choices |
| A database test fails after a second run | Remove its test containers with their volumes, then run it again |
