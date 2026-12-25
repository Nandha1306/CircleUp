# 1. Big picture

[Index](README.md) · Next: [Reading the code](02-reading-the-code.md)

## The one-minute answer

> "CircleUp is a group-first app for friends. A person signs in with an email code, joins a group, and then shares live location, photos, expenses, events and audio or video calls with that group. It has a web app, a mobile app and an admin app. The backend is nine small services behind one gateway, and each service owns its own database."

## The services

| Service | Port | Owns |
| --- | --- | --- |
| Identity | 8101 | Accounts, email codes, sessions, tokens, parent links |
| Groups | 8102 | Groups, members, roles, invites |
| Realtime | 8104 | WebSocket connections and "something changed" messages |
| Location | 8105 | Live shares, latest points, pins |
| Media | 8106 | Photo uploads, processing, albums |
| Notifications | 8107 | Inbox and preferences; email delivery is built but not connected |
| Expenses | 8108 | Expenses, splits, balances, settlements |
| Calls | 8109 | Call state and permission to join |
| Events | 8110 | Group events and RSVP |

The list lives in [service-inventory.json](../../packages/service-inventory.json). Port 8103 belonged to a removed policy service.

## The tools

| Tool | What it is | Why we use it |
| --- | --- | --- |
| TypeScript | JavaScript with types | Finds many mistakes before the code runs |
| Fastify | Web server library | Handles routes, validation and hooks |
| PostgreSQL | Relational database | Transactions keep related data correct |
| Valkey | Fast in-memory store, compatible with Redis | Event streams, one-time tickets, replay history |
| APISIX | API gateway | One entry point that sends each path to the right service |
| gRPC | Service-to-service calls | Fast, with a shared contract |
| LiveKit | Audio and video server | Carries call media, which our services never touch |
| React | UI library | Web and admin screens |
| React Native | Mobile UI library | The mobile app |

**Common trap:** our events use **Valkey Streams**, not NATS or Kafka.

## Follow one request

A user opens the expenses list:

```text
Browser
  → APISIX gateway           picks the service from the path
  → Expenses service (mTLS)  accepts only a caller with a trusted certificate
  → checks the JWT           who is this user?
  → asks Identity (gRPC)     is this login still active?
  → asks Groups (gRPC)       is this user in the group?
  → PostgreSQL               reads the rows
  → JSON back to the browser
```

Each check answers a different question. Passing one never replaces another.

Follow it in the code:

| Step | File |
| --- | --- |
| Browser sends the request | [expenses-ui/api.ts](../../packages/expenses-ui/api.ts) |
| Gateway picks the service | [local/gateway.ts:20](../../scripts/local/gateway.ts#L20-L36) |
| Service requires a certificate | [server/index.ts:43](../../packages/server/index.ts#L19-L53) |
| JWT is checked | [requests.ts:79](../../packages/member-auth/requests.ts#L79-L113) |
| Identity confirms the login | [session-status.ts:52](../../packages/member-auth/session-status.ts#L52-L67) |
| Groups confirms the member | [expenses/membership.ts](../../services/expenses/src/membership.ts) → [groups/membership.ts:18](../../services/groups/src/membership.ts#L17-L53) |
| Rows are read | [expenses/repository.ts:217](../../services/expenses/src/repository.ts#L217-L260) |

The [code tour](07-code-tour.md) does the same for every topic.

## Why microservices?

- **Benefit:** a team can change one service without touching others, and one failure does not stop everything. If Calls is down, expenses still work.
- **Cost:** there are more parts to run, network calls can fail, and data in different services cannot share one transaction. We handle that with deadlines and the outbox (part 4).
- **Honest answer to "was it needed?":** a single app would be simpler at this size. We chose separate services for clear ownership between team members and to isolate failures.

## Why one database per service?

If Expenses read the Groups tables directly, a change in Groups could break Expenses. Instead Expenses asks Groups through a contract. In local mode there is one PostgreSQL server with a separate database for each service.

## Policies

Admins can change rules such as group size and maximum call length without a code change. A rule can be set for everyone (`global`), a region or an organization. The most specific one wins:

```sql
WHERE p.scope IN ('global','region:'||region,'organization:'||lower(organization))
ORDER BY CASE p.scope WHEN 'global' THEN 0 WHEN 'region:'||region THEN 1 ELSE 2 END DESC LIMIT 1
```

This is from [005_scoped_policy.sql](../../services/groups/migrations/005_scoped_policy.sql). `ORDER BY ... DESC LIMIT 1` puts organization first, then region, then global, and keeps one row.
