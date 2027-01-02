# CircleUp architecture

Checked against the code on 29 December 2026.

## The big picture

```text
Web app    Admin site    Android app
     \          |          /
      HTTPS and WebSocket
               |
        APISIX gateway                 one public address, rate limit
               |  HTTPS with client certificates (mTLS)
   +-----------+-----------+
   |     ten services      |  <-- private gRPC calls, also mTLS
   +-----------+-----------+
      |                 |
 PostgreSQL        Valkey streams      background workers read these
 one database      one per producer    and write inbox rows, emails,
 per service                           push notices and live signals

Also: private object storage (photos), LiveKit (call audio and video),
Brevo (email), Firebase (Android push)
```

## Services

| Service | Owner | HTTP | Private gRPC | What it owns |
| --- | --- | --- | --- | --- |
| Identity | Nandha | 8101 | 9101 | Sign-in, sessions, profiles, age rules, parents, teachers, account deletion |
| Groups | Pavi | 8102 | 9102 | Circles, invites, members, classes, blocks, **chat** |
| Realtime | Nandha | 8104 | none | WebSocket tickets, live signals, replay after a lost connection |
| Location | Pavi | 8105 | 9105 | Live shares, pins, arrival alerts |
| Media | Mohan | 8106 | none | Photos, folders, storage limits, image worker |
| Notifications | Niviya | 8107 | none | Inbox, unread count, preferences, browser push, phone push, invitation email |
| Expenses | Mohan | 8108 | none | Expenses, balances, settlements, reminders, parent payments |
| Calls | Nandha | 8109 | 9109 | Call state, ringing, limits, LiveKit join tokens |
| Events | Niviya | 8110 | none | Events, answers, reminders, polls |
| Admin | Niviya | 8111 | 9111 photo previews, 9112 organizations | Reports, places, regions, organizations, audit |

Ports 8103 and 9103 are not used. The list lives in [service-inventory.json](../packages/service-inventory.json).

## Rules every service follows

- **Own data only.** A service never reads another service's database. It asks over gRPC or listens to events.
- **Check on the server.** Each request checks the login token, asks Identity whether the session is still active, and checks circle membership. Hiding a button is not a check.
- **Fail closed.** If a needed service does not answer, the request is refused (503), not allowed.
- **Safe to repeat.** Writes take an `Idempotency-Key` where a repeat would do harm, so a second tap does not apply twice.
- **Own policy.** Each service stores, checks and audits its own admin rules. The order is organization, then region, then global.

## How an event travels

1. The service saves its change **and** an event row (the "outbox") in one database transaction.
2. Its publisher process sends the row to a Valkey stream such as `groups.events`.
3. Workers read the stream. An event can arrive twice, so each worker remembers what it already handled.

Events carry ids, not names, messages or coordinates.

## How a screen updates live

1. Realtime's group feed reads the streams and saves a small signal per circle, for example `chat.changed`.
2. The WebSocket sends that signal to members who have the circle open.
3. The app then **asks the API again** for the data. The signal itself never contains the content.
4. After a lost connection, the app sends its last position and receives what it missed. If that is too old, it is told to reload.

Signals: `membership.changed`, `share.stopped`, `chat.changed`, and `snapshot.changed` for everything else. See [group.ts](../packages/events/group.ts) and [protocol.ts](../packages/realtime-client/protocol.ts). Older phone apps reject a signal they do not know, so a new signal needs a new phone build.

## How chat works

Chat is part of Groups, because Groups already knows the members, the owner and the blocks.

| Step | Where |
| --- | --- |
| Table `group_messages`, ordered by a sequence number | [016_chat.sql](../services/groups/migrations/016_chat.sql) |
| Read a page of 50, send, delete | [messages.ts](../services/groups/src/messages.ts) |
| Effective organization, region, then global switch | [chat-policy.ts](../services/groups/src/chat-policy.ts), [017_chat_policy.sql](../services/groups/migrations/017_chat_policy.sql) |
| Check availability while chat is off | `GET /v1/groups/:groupId/messages/availability` in [messages.ts](../services/groups/src/messages.ts) |
| Shared web and phone logic | [chat-ui](../packages/chat-ui) |
| Screens | [web](../apps/web/features/GroupChat.tsx), [phone](../apps/mobile/features/GroupChat.tsx) |

- A new member can read the older messages.
- The sender or the circle owner can delete a message. It is really deleted, not hidden.
- If you block someone, you stop seeing their messages. They are not told and still see yours.
- "Download my data" includes your messages, and deleting the account removes them.
- The admin can disable chat for an organization, region or everyone. Turning it off blocks reading, sending and deleting, but leaves stored messages in place so they return when chat is enabled again.
- A message can carry one photo ([018_chat_photos.sql](../services/groups/migrations/018_chat_photos.sql)). The app uploads it to the circle's album, waits until it is checked, then sends its ID. Media checks membership each time it is opened. Deleting the message keeps the photo in the album.
- Typing and read marks ([chat-marks.ts](../services/groups/src/chat-marks.ts), [019_chat_marks.sql](../services/groups/migrations/019_chat_marks.sql)): the newest page also says who is typing and how far each person has read. Both use the `chat.changed` signal; there is no new one.
- A refresh reads as many pages again as are on screen, then replaces them together, so removed messages disappear.
- Not built: editing, a push notice for each message.

## Clients

The web app, the admin site (React and Vite) and the phone app (React Native with Expo) share their logic through `packages/*-ui`. Each app has its own screens. The phone app is tested on Android only.

## Technology

Node.js 24, strict TypeScript, Fastify, pnpm workspaces, PostgreSQL with plain SQL migrations, Valkey, APISIX, LiveKit, Vitest, Docker and GitHub Actions. Each service has one Docker image; its workers use the same image with a different command. See [Staging](12-staging.md).

## Security in short

- Sign-in is a code sent by email. Codes and refresh tokens are stored only as hashes.
- The phone app keeps its refresh token in the phone's encrypted store, so closing the app does not sign the member out. Sign out removes it. The access token stays in memory.
- Admins need an authenticator code and a permission per area.
- Photos are re-encoded, which removes location and camera data. Every view checks membership again.
- Money is whole minor units (cents, paise), so totals are exact. The app records payments and never moves money.

Open risks are in [Threats](10-threats.md).
