# 01. Overview and request flow

[Index](README.md) · Next: [Database](02-database.md)

## Words you need

- **WebRTC**: the browser feature that sends live audio and video.
- **SFU** (Selective Forwarding Unit): a server that receives each person's
  stream once and forwards it to the others. Without it, 8 people would each
  upload their video 7 times.
- **LiveKit**: the open-source SFU we run. A **room** is one conversation inside it.
- **Signaling**: the WebSocket conversation that sets the call up (who is here,
  how to connect). The audio and video then travel separately.
- **Room grant**: the answer to "join". It holds the LiveKit address
  (`signalingUrl`), a short **token**, and the token's expiry time.
- **Token (JWT)**: signed JSON. LiveKit trusts it because only the Calls service
  and LiveKit know the secret used to sign it.

## Who does what

| Part | Job |
| --- | --- |
| Calls service | Decides who may start or join. Keeps the record. |
| Groups service | Answers "is this user an active member?" |
| LiveKit | Moves audio and video. Knows nothing about groups. |
| PostgreSQL | Stores calls, participants, policy and unsent events. |

## The flow

```
Browser                Calls (8109)          Groups          LiveKit
  | POST /calls {audio}   |                    |                |
  |---------------------->| CheckMembership -->|                |
  |                       | CreateRoom ------------------------>|
  |<-- 201 {id, ringing} -|                    |                |
  | POST /calls/{id}/join |                    |                |
  |---------------------->| CheckMembership -->|                |
  |<-- {url, token} ------|                    |                |
  | connect with token (WebSocket + media) -------------------->|
```

## A traced example

Asha is user `a1…`, in group `g1…`, region `IN`.

1. `POST /v1/groups/g1…/calls` with `{"mode":"audio"}` and an `Idempotency-Key`.
2. Calls reads Asha's id from her verified login token, never from the body.
3. Groups answers `active: true, role: 2 (owner), region: IN`.
4. Policy for `IN` is `enabled, 8 people, 3600 seconds`.
5. Calls saves call `c1…` as `ringing`, saves a `call.ringing` event, creates
   LiveKit room `c1…`, commits, and returns `201`.
6. Asha calls `join`. She is recorded as a participant and gets a 60-second token.
7. Ravi joins. Two different people have joined, so the status becomes `active`.
8. Both leave. The last leave sets `ended`, queues `call.ended`, deletes the room.

Starting a call does **not** join you. The client starts, then joins.

## The HTTP routes

All member routes are under `/v1/groups/{groupId}/calls`.

| Method and path | Meaning | Success |
| --- | --- | --- |
| `POST /` | start | 201 |
| `GET /active` | the live call | 200 |
| `POST /{callId}/join` | join, get a grant | 200 |
| `DELETE /{callId}/participation` | leave | 204 |
| `DELETE /{callId}` | end for everyone | 204 |

| Error | When |
| --- | --- |
| 401 | no valid login token |
| 403 | not an active member, group below its minimum size, calls disabled, not allowed to end |
| 404 | unknown group, no live call, or the call belongs to another group |
| 409 | a call is already live, call full, call ended, retry key reused differently |
| 503 | Groups, LiveKit or the database is unavailable |

## TypeScript and Fastify, quickly

```ts
  app.post(base + '/:callId/join', async (request, reply) => {
    // The response holds a room token, which no cache may keep.
    reply.header('Cache-Control', 'no-store');
    const { actor, groupId, callId } = await member(request, true);

    return joinCall(pool, rooms, actor, {
      groupId,
      callId,
      key: retryKey(request),
      requestId: request.id,
    });
  });
```

`app.post` registers a **route**. `:callId` is a path parameter, read from
`request.params`. `async` means the function may `await` slow work. Whatever it
returns is sent as JSON.

```ts
export interface RoomGrant {
  signalingUrl: string;
  token: string;
  expiresAt: string;
}
```

An **interface** describes the shape of an object. It disappears when the code
runs; it only helps the compiler catch mistakes.

[Index](README.md) · Next: [Database](02-database.md)
