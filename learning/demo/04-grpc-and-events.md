# 4. gRPC, events and realtime

Previous: [Security](03-security.md) · [Index](README.md) · Next: [Features](05-features.md)

## Which kind of communication, and when?

| Need | We use | Example |
| --- | --- | --- |
| App talks to backend | REST (HTTP and JSON) | Add an expense |
| A service needs an answer **now** | gRPC | Is this user a member? |
| A service announces something that **happened** | Valkey Stream | Photo submitted |
| Server tells the app something changed | WebSocket | Location updated |
| Audio and video | LiveKit (WebRTC) | Group call |

## Protobuf

A `.proto` file is the contract between services. From [internal.proto](../../docs%20v2/internal.proto):

```proto
service CallControlService {
  rpc StartEventCall(StartEventCallRequest) returns (EventCall);
}

message StartEventCallRequest {
  string group_id = 1;
  string event_id = 2;
  string actor_id = 3;
  string idempotency_key = 4;
  bool video = 5;
}
```

- `service` is a set of functions. `rpc` is one function. `message` is the shape of its input or output.
- `= 1` is the **field number**. The binary data carries this number, not the field name. Never change or reuse one, or old and new versions will misread each other.
- An enum starts with `ROLE_UNSPECIFIED = 0` because proto3 uses 0 when nothing was sent. An unset role must never look like a real role.
- `optional` lets the reader tell "not sent" from "empty".
- `loadSync` changes `group_id` to `groupId` for JavaScript.

We load the file when the service starts, so there is no generated code. That is simple, but the TypeScript types are written by hand and could drift from the proto.

### The six private services

| Service | Provided by | Question it answers |
| --- | --- | --- |
| MembershipService | Groups | Is this user in this group, and with what role? |
| EligibilityService | Identity | May this person join under this age rule? |
| SessionStatusService | Identity | Is this login still active? |
| GuardianshipService | Identity | Who is this child's parent, or this parent's children? |
| ProfileService | Identity | What are these members' display names? |
| CallControlService | Calls | Start a call for this event |

## gRPC server

From [groups/membership.ts](../../services/groups/src/membership.ts):

```ts
const server = new grpc.Server();
server.addService(membershipService(), {
  CheckMembership: async (call, done) => {
```

- `addService` connects each `rpc` in the proto to a function.
- `call.request` is the input.
- `done(error, result)` sends the reply: `done(null, {...})` for success, `done({ code, message })` for failure.
- `bindAsync` starts listening. The final `true` in `createSsl(ca, keys, true)` requires a client certificate, which is mTLS.

## gRPC client

From [events/calls.ts:44](../../services/events/src/calls.ts#L44-L86):

```ts
return new Promise((resolve, reject) => {
  this.client.makeUnaryRequest(
    this.method.path,
    this.method.requestSerialize,
    this.method.responseDeserialize,
    request,
    { deadline: Date.now() + 1500 },
    (error, result) => {
```

| Part | Meaning |
| --- | --- |
| `new Promise` | gRPC uses callbacks; this lets callers use `await` |
| `makeUnaryRequest` | Unary means one request and one reply |
| `path` | Which function to call |
| `requestSerialize` | Turn the object into bytes |
| `responseDeserialize` | Turn bytes back into an object |
| `deadline` | Give up after 1.5 seconds |

gRPC status codes become user-facing errors: `ALREADY_EXISTS` becomes "call already active", and anything unexpected becomes "calls unavailable".

**Fail closed:** if Groups cannot answer, we refuse the request with 503. We never assume the user is a member.

**gRPC or REST?** gRPC messages are small and binary, use HTTP/2 and have a strict contract. Browsers cannot call it directly, so the public API is REST.

## The outbox: saving and announcing together

**Problem:** we save an expense and then publish an event. If the server crashes between the two, the event is lost forever.

**Solution:** write the event into a table in the **same transaction**. From [expenses/repository.ts:173](../../services/expenses/src/repository.ts#L160-L180):

```ts
await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [eventId, event]);
...
await client.query('COMMIT');
```

Now both are saved or neither is. A background worker publishes later. From [producer.ts:50](../../packages/events/producer.ts#L46-L66):

```sql
WHERE published_at IS NULL AND next_attempt_at<=now()
  AND (lease_until IS NULL OR lease_until<=now())
ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED
```

- Take up to 10 unpublished rows.
- `SKIP LOCKED` lets two workers take different rows.
- The **lease** reserves a row for 60 seconds. If the worker dies, another can take it later.
- If publishing fails, try again after 5 seconds.

## Valkey Streams

A stream is a list that messages are added to. From [stream.ts](../../packages/events/stream.ts):

| Command | Meaning |
| --- | --- |
| `XADD` | Add a message |
| `XGROUP CREATE` | Create a team of readers that share the work |
| `XREADGROUP ... >` | Give me messages nobody in my group has received |
| `XACK` | I finished this one |
| `XAUTOCLAIM` | Take over a message whose reader died |

### Handling the same message twice

If a worker finishes but crashes before `XACK`, the message comes again. This is **at-least-once delivery**. So each consumer records what it processed. From [realtime/events/repository.ts:27](../../services/realtime/src/events/repository.ts#L18-L42):

```ts
'INSERT INTO realtime.processed_events(consumer_name,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id'
...
if (receipt.rowCount) {
```

The first time, a row is inserted and the work runs. The second time nothing is inserted, so the work is skipped. The receipt and the work are in one transaction.

A message that fails 5 times goes to a **dead-letter stream** for a person to inspect, so it cannot block the queue.

## Realtime (WebSocket)

HTTP lets only the app ask. A WebSocket stays open, so the server can speak first.

### Why a ticket?

A browser cannot add an `Authorization` header to a WebSocket. Putting the JWT in the URL would leak it into logs. So:

```text
1. POST /v1/realtime/tickets with the JWT  → one-time ticket, valid at most 30 seconds
2. Open the socket                         → no secret in the URL
3. First message: { type: "authenticate", ticket }
4. { type: "subscribe", groupId }          → server checks membership with Groups
```

From [tickets.ts:89](../../services/realtime/src/tickets.ts#L88-L93):

```ts
const value = await this.client.getdel(this.key(ticket));
```

`GETDEL` reads and deletes in one step, so if two connections use the same ticket only one succeeds.

### What the server sends

It does not send the location or call itself. It sends "something changed in this group", and the app loads fresh data through the normal API. That API checks permission again, so private data does not leak through the socket.

### Missed messages

Each message has a cursor with a sequence number. After reconnecting, the app sends its last cursor:

- History is still kept: the server sends only what was missed.
- History is gone: the server sends `resync_required` and the app reloads everything.

### Limits in [socket.ts](../../services/realtime/src/socket.ts)

| Rule | Reason |
| --- | --- |
| 5 seconds to authenticate | Idle strangers cannot hold connections |
| 4096-byte messages, 8 waiting | One client cannot fill the memory |
| 32 groups per socket | Limits work per user |
| Heartbeat every 10 seconds | The app notices a dead connection |
| Recheck about every second | A removed member or logged-out user is disconnected |

**Limitation:** the server polls about once a second, so updates are near-instant, not instant.
