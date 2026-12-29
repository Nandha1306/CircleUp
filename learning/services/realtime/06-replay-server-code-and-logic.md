# 06 · A05 server replay: code and logic

[Previous: Design and status](05-replay-and-client-plan.md) · [Index](README.md) · [Next: Client recovery](07-reconnect-client-code-and-logic.md)

**Study goal:** Explain why replay storage is disposable, why cursors need a generation and why the same ordered read path prevents a replay/live handoff gap.

## Before and after

A04 stored only a subscription Set and returned REPLAY_UNAVAILABLE. With A05 replay configured, the socket now tails bounded per-group invalidations. Configured bootstrap creates ValkeyReplay using REALTIME_REPLAY_URL, falling back to the ticket cache URL but a separate namespace; ready/close include that adapter. A04 test fixtures may omit replay and preserve their explicit unavailable outcome. Replay itself needs no SQL migration. The owner producer integration now adds Groups 004 and Location 003; see lesson 09.

Public and upstream routes now agree on /v1/realtime/tickets and /v1/realtime/socket. The former unprefixed routes are removed. Cursors have changed from bare stream IDs to opaque group/generation/sequence bookmarks; old IDs are accepted as recovery requests and resync instead of pretending to replay. Old clients need the new event/resync/ready protocol; update client/server together.

## Language and storage vocabulary

An interface describes a shape; a class stores state and methods. A generic Map<string, GroupState> maps a string key to a typed object. A Set stores unique values. Array.filter selects matching entries; slice(0,100) takes the first page; map transforms each entry into an outgoing object. Object spread copies fields; optional chaining safely accesses an absent object. await waits for a Promise before proceeding. These are TypeScript/JavaScript features, not authorization rules.

A generation is a random identity for one lifetime of a group replay log. A sequence is its ordered position. A cursor joins group UUID, generation UUID and sequence with slashes. The same sequence in a different generation is not the same bookmark. A replay invalidation says reload a protected snapshot; it contains no old coordinates, email, DOB or token.

## services/realtime/src/replay.ts

Each group has one bounded JSON document in Valkey. This makes append/deduplication/pruning one atomic server operation. The producer-owned durable event stream is untouched.

[Open source](../../../services/realtime/src/replay.ts).

### Shapes before operations

```ts
export type InvalidationKind = 'membership.changed' | 'share.stopped' | 'snapshot.changed';
```

```ts
export interface ReplayEvent {
  id: string;
  groupId: string;
  kind: InvalidationKind;
  cursor: string;
}
```

```ts
export interface ReplayPage {
  cursor: string;
  events: ReplayEvent[];
  more: boolean;
  resync: boolean;
}
```

```ts
export interface ReplayStore {
  read(groupId: string, cursor?: string): Promise<ReplayPage>;
}
```

```ts
interface StoredEvent { id: string; kind: InvalidationKind; seq: number; at: number }
```

```ts
interface History { generation: string; last: number; floor: number; events: StoredEvent[] }
```

Interfaces and unions describe shapes for TypeScript. They disappear at runtime; frame validators and storage checks still inspect actual values. Optional ? means absent is allowed; it does not mean a caller may bypass authorization.

### constructor

```ts
/** Defaults retain at most 15 minutes/1000 invalidations, with 100-event pages. */
  constructor(url: string, private readonly ttlMs = 900_000, private readonly limit = 1000) {
    const address = new URL(url);
    const local = process.env.REALTIME_LOCAL_FIXTURE === '1' && process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);
    if (address.protocol !== 'rediss:' && !(local && address.protocol === 'redis:')) throw new Error('Replay requires TLS');
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 50 || ttlMs > 3_600_000 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid replay bounds');
    const tls = valkeyTlsOptions(address.protocol, address.hostname, {
      caFile: process.env.REALTIME_VALKEY_CA_FILE,
      certFile: process.env.REALTIME_VALKEY_CERT_FILE,
      keyFile: process.env.REALTIME_VALKEY_KEY_FILE,
    });

    this.client = new Redis(url, {
      lazyConnect: true, enableOfflineQueue: false, retryStrategy: () => null,
      maxRetriesPerRequest: 0, connectTimeout: 2000, commandTimeout: 2000,
      ...(tls ? { tls } : {}),
    });
    this.client.on('error', () => {});
  }
```

`valkeyTlsOptions` ([valkey-tls.ts](../../../packages/events/valkey-tls.ts)) builds the TLS settings. A CA file lets us verify the server. Mutual TLS (mTLS) also makes us prove who we are, using `REALTIME_VALKEY_CERT_FILE` and `REALTIME_VALKEY_KEY_FILE`. Set both or neither: half an identity, or a certificate on a non-TLS address, stops startup. It returns `undefined` for the local `redis://` fixture.

Receive URL and bounded retention policy. Defaults are 15 minutes and 1000 entries; tests may use short TTLs. TLS is required except explicit non-production loopback fixtures. The Redis client has bounded connect/command time, no offline write queue and no hidden retry loop. Its error listener avoids printing raw connection credentials. Constructor parameter properties store ttlMs/limit automatically; readonly prevents replacing those settings.

### ready

```ts
/** Recover connections explicitly without hiding writes in an offline queue. */
  async ready(): Promise<void> {
    if (['wait', 'end'].includes(this.client.status)) await this.client.connect();
    await this.client.ping();
  }
```

Reconnect explicitly for wait/end states and PING before an operation. A dependency failure is visible and closes/retries at the owning socket/client boundary rather than claiming delivery.

### history

```ts
/** Validate group identity before interpolating the cache namespace. */
  private async history(groupId: string, event?: { id: string; kind: InvalidationKind }): Promise<History> {
    if (!uuid.test(groupId)) throw new Error('Invalid replay group');
    groupId = groupId.toLowerCase();
    await this.ready();
    const raw = await this.client.eval(update, 1, `realtime:replay:{${groupId}}`,
      randomUUID(), this.ttlMs, event ? 'append' : 'read',
      event?.id ?? '', event?.kind ?? '', this.limit) as string;
    const state = JSON.parse(raw) as History;
    if (!Array.isArray(state.events)) state.events = [];
    return state;
  }
```

Validate/canonicalize group UUID, ensure transport readiness and call EVAL with a fixed script plus separate key/arguments. Curly braces put this group key in one Redis cluster hash slot, although deployment compatibility still requires validation. A new UUID is used only if the key has expired/reset. JSON.parse reads the bounded document; Lua encodes an empty array as an empty object, so normalize an empty events value to []. This method is private: only typed read/append expose storage operations.

### append

```ts
/** Trusted internal ingress accepts metadata only; no location history or credentials are stored. */
  async append(groupId: string, id: string, kind: InvalidationKind): Promise<void> {
    if (!uuid.test(id) || !['membership.changed', 'share.stopped', 'snapshot.changed'].includes(kind)) {
      throw new Error('Invalid invalidation');
    }
    await this.history(groupId, { id: id.toLowerCase(), kind });
  }
```

This trusted internal method validates business event UUID and the narrow invalidation kind, normalizes UUID case and invokes the atomic append. It is not an HTTP endpoint. Duplicate IDs are suppressed only while retained; a retry after expiry can become a harmless invalidation again. No exactly-once external side effect is claimed.

### read

```ts
/** Return contiguous retained entries or a new recovery boundary; never fabricate missing history. */
  async read(groupId: string, cursor?: string): Promise<ReplayPage> {
    groupId = groupId.toLowerCase();
    const state = await this.history(groupId);
    const bookmark = cursor ? parseCursor(cursor) : undefined;
    const head = `${groupId}/${state.generation}/${state.last}`;
    if (!bookmark || bookmark.groupId !== groupId || bookmark.generation !== state.generation ||
        bookmark.sequence < state.floor || bookmark.sequence > state.last) {
      return { cursor: head, events: [], more: false, resync: true };
    }
    const pending = state.events.filter(event => event.seq > bookmark.sequence);
    const page = pending.slice(0, 100);
    return {
      cursor: page.length ? `${groupId}/${state.generation}/${page.at(-1)!.seq}` : cursor!,
      events: page.map(event => ({ id: event.id, groupId, kind: event.kind,
        cursor: `${groupId}/${state.generation}/${event.seq}` })),
      more: pending.length > page.length,
      resync: false,
    };
  }
```

Lowercase the group before building the namespace/cursor. Decode the supplied bookmark. A missing, wrong-group, reset-generation, trimmed or future bookmark returns resync=true at the current head with no historical data. For a valid bookmark select retained events strictly after it, take at most 100 and return the last returned cursor plus more. If nothing is new, preserve the requested bookmark. floor is the last removed sequence, so a bookmark exactly at floor can replay the next retained event; anything below cannot. Authorization happens before callers invoke this method.

### close

```ts
/** Cache loss is recovered through snapshots; disconnect does not mutate durable producer data. */
  close(): void { this.client.disconnect(); }
```

Disconnect only the replay connection. This does not trim a producer stream or remove persistent business records.

## packages/events/group.ts

The existing event schema is validated first. Approved membership.changed/share.stopped and the additive location.changed envelope become safe group invalidations.

[Open source](../../../packages/events/group.ts).

### groupInvalidation

```ts
export function groupInvalidation(input: unknown): {
  id: string; groupId: string; kind: 'membership.changed' | 'share.stopped' | 'snapshot.changed';
} {
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 16_384) throw new Error('INVALID_GROUP_EVENT');
  if (!valid(input)) throw new Error('INVALID_GROUP_EVENT');
  const event = input as { id: string; type: 'membership.changed' | 'share.stopped' | 'location.changed'; source: string; data: { groupId: string } };
  if (event.type === 'membership.changed' && event.source === 'groups' ||
      ['share.stopped', 'location.changed'].includes(event.type) && event.source === 'location') {
    return { id: event.id.toLowerCase(), groupId: event.data.groupId.toLowerCase(), kind: event.type === 'location.changed' ? 'snapshot.changed' : event.type };
  }
  throw new Error('UNSUPPORTED_GROUP_EVENT');
}
```

Bound serialized input at 16 KiB, then run Ajv schema validation. Match source/type explicitly and extract only id, groupId and kind. Reject private account.revoked and unrelated events even if their envelope is otherwise valid. Lowercase UUIDs to avoid separate upper/lowercase cache namespaces. This is validation of an internal provider adapter boundary; no client can submit a group event publicly.

## services/realtime/src/ingestion.ts

This library function remains a direct validation/append boundary. The actual producer stream worker is now GroupFeed, explained in [lesson 09](09-producers-and-member-access.md); it owns pending recovery and ACK.

[Open source](../../../services/realtime/src/ingestion.ts).

### ingestGroupEvent

```ts
/** Bridge approved producer envelopes to non-sensitive invalidations, never raw payload forwarding. */
export async function ingestGroupEvent(store: ValkeyReplay, input: unknown): Promise<void> {
  const event = groupInvalidation(input);
  await store.append(event.groupId, event.id, event.kind);
}
```

Convert a validated producer envelope into safe metadata and await the replay append. The older helper tests call this boundary directly. Actual Groups/Location transactions now publish through their owner outboxes, and GroupFeed validates, appends then ACKs. See [lesson 09](09-producers-and-member-access.md) for the running path and its disposable-projection distinction from A03.

## services/realtime/src/socket.ts

A05 extends existing actor/expiry/frame protections. Unchanged send/error/queue mechanics remain explained in lesson 04; these are the changed/new methods.

[Open source](../../../services/realtime/src/socket.ts).

### frame

```ts
/** Validate exact wire shapes before a frame can mutate connection state. */
export function frame(body: string): Frame {
  let value;
  try { value = JSON.parse(body); } catch { throw new RealtimeError(400, 'INVALID_FRAME'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RealtimeError(400, 'INVALID_FRAME');
  const allowed = value.type === 'authenticate' ? ['type', 'ticket'] : ['type', 'groupId', 'cursor'];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new RealtimeError(400, 'INVALID_FRAME');
  if (value.type === 'authenticate' && typeof value.ticket === 'string' && value.ticket.length === 43) return value;
  if (['subscribe', 'unsubscribe'].includes(value.type) && typeof value.groupId === 'string' && uuid.test(value.groupId)) {
    value.groupId = value.groupId.toLowerCase();
    if (value.type === 'unsubscribe' && value.cursor !== undefined) throw new RealtimeError(400, 'INVALID_FRAME');
    if (value.cursor !== undefined && (typeof value.cursor !== 'string' || value.cursor.length > 120 ||
        !parseCursor(value.cursor) && !/^\d{1,20}-\d{1,20}$/.test(value.cursor))) {
      throw new RealtimeError(400, 'INVALID_FRAME');
    }
    return value;
  }
  throw new RealtimeError(400, 'INVALID_FRAME');
}
```

Validate the exact client shape. Group UUIDs normalize to lowercase. A new cursor must parse as group/generation/sequence; legacy numeric stream IDs remain syntactically accepted so read can return a snapshot recovery boundary. A cursor never authorizes its group.

### constructor

```ts
/** Register listeners immediately and start the deadline before awaiting external providers. */
  constructor(
    private readonly socket: WebSocket,
    private readonly tickets: TicketService,
    private readonly membership: MembershipProvider,
    private readonly finished: () => void,
    handshakeMs = 5000,
    private readonly replay?: ReplayStore,
    private readonly pollMs = 1000,
  ) {
    this.timer = setTimeout(() => this.fail('AUTHENTICATION_TIMEOUT', 1008), handshakeMs);
    // Install listeners synchronously, before ticket/storage awaits can lose a frame.
    socket.on('message', (data, binary) => this.enqueue(data, binary));
    socket.once('close', () => this.cleanup());
    socket.once('error', () => this.cleanup());
    this.heartbeat = setInterval(() => {
      if (this.actor) this.send({ type: 'heartbeat' });
    }, 10_000);
    this.heartbeat.unref();
    this.schedule();
  }
```

Remember an optional replay store and default one-second polling interval. Attach existing listeners synchronously and start the handshake deadline. When a store exists, schedule one polling task. A separate ten-second heartbeat reports authenticated connection liveness without revealing group state. Tests can inject a faster poll interval; normal startup uses the default. Every connection owns its own tail, so two instances do not load-balance events away from one another.

### handle

```ts
/** Authenticate once, then authorize every subscription/replay request with a fresh RPC. */
  private async handle(message: Frame): Promise<void> {
    if (!this.actor) {
      if (message.type !== 'authenticate') throw new RealtimeError(401, 'AUTHENTICATION_REQUIRED');
      const actor = await this.tickets.consume(message.ticket);
      if (this.closed) return;
      this.actor = actor;
      clearTimeout(this.timer);
      this.expiryTimer = setTimeout(() => this.fail('INVALID_SESSION', 1008), Math.max(1, actor.expiresAt - Date.now()));
      this.send({ type: 'authenticated' });
      return;
    }
    if (message.type === 'authenticate') throw new RealtimeError(400, 'ALREADY_AUTHENTICATED');
    if (message.type === 'unsubscribe') {
      this.subscriptions.delete(message.groupId);
      this.bookmarks.delete(message.groupId);
      this.send({ type: 'unsubscribed', groupId: message.groupId });
      return;
    }
    await this.tickets.active(this.actor);
    const decision = await this.membership.check(message.groupId, this.actor.userId);
    if (this.closed) return;
    if (decision.active !== true || ![1, 2].includes(decision.role) || decision.groupFeaturesAvailable !== true ||
        !/^\d+$/.test(String(decision.revision))) {
      throw new RealtimeError(403, 'SUBSCRIPTION_DENIED');
    }
    if (this.subscriptions.size >= 32 && !this.subscriptions.has(message.groupId)) {
      throw new RealtimeError(429, 'SUBSCRIPTION_LIMIT');
    }
    this.subscriptions.add(message.groupId);
    this.send({ type: 'subscribed', groupId: message.groupId, revision: String(decision.revision) });
    if (this.replay) {
      this.bookmarks.set(message.groupId, { cursor: message.cursor, catchup: 0, ready: false });
      await this.deliver(message.groupId);
    } else if (message.cursor !== undefined) {
      // A05 supplies history; this explicit outcome never pretends a cursor was replayed.
      this.send({ type: 'resync_required', groupId: message.groupId, code: 'REPLAY_UNAVAILABLE' });
    }
  }
```

Authenticate once as before, retaining original access expiry. Unsubscribe deletes both subscription and replay bookmark. For subscribe, validate live session/membership and limits before recording a bookmark. Send subscribed, then call deliver. If no replay store was explicitly injected, retain the A04 fixture REPLAY_UNAVAILABLE outcome. A bookmark starts ready=false and catchup=0 so the first replay can be capped.

### schedule

```ts
/** Poll the same ordered log for catch-up and live work; there is no listener handoff gap. */
  private schedule(): void {
    if (this.closed) return;
    this.pollTimer = setTimeout(() => {
      if (this.closed) return;
      if (this.queued >= 8) { this.schedule(); return; }
      this.queued++;
      this.chain = this.chain.then(async () => {
        // Idle and legacy sockets must observe revocation too, on every instance.
        if (this.actor) await this.tickets.active(this.actor);
        for (const groupId of this.subscriptions) {
          if (this.closed) break;
          if (this.replay) await this.deliver(groupId);
          else await this.authorize(groupId);
        }
      }).catch(error => {
        const code = error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';
        this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
      }).finally(() => {
        this.queued--;
        this.schedule();
      });
    }, this.pollMs);
  }

  /** Ask the owner rather than trusting a cached membership or invalidation notification. */
  private async authorize(groupId: string): Promise<void> {
    if (!this.actor || this.closed) return;
    await this.tickets.active(this.actor);
    const decision = await this.membership.check(groupId, this.actor.userId);
    if (!decision.active || ![1, 2].includes(decision.role) || !decision.groupFeaturesAvailable) {
      throw new RealtimeError(403, 'SUBSCRIPTION_DENIED');
    }
  }
```

Use one timer, then append delivery to the same Promise chain as incoming frames. A full eight-task queue postpones polling. Reauthorize/read each subscribed group sequentially; after completion decrement queued and schedule the next pass. No overlapping interval callbacks accumulate. Dependency failure closes the socket safely, letting the shared client reconnect. Each instance reads its own cursors from the same shared log; there is no shared consumer group that would divide events between instances.

### deliver

```ts
/** Reauthorize every batch, then advance only through contiguous retained pages. */
  private async deliver(groupId: string): Promise<void> {
    const bookmark = this.bookmarks.get(groupId);
    if (!bookmark || !this.actor || !this.replay || this.closed) return;
    await this.authorize(groupId);
    if (this.closed) return;
    let page = await this.replay.read(groupId, bookmark.cursor);
    if (this.closed) return;
    if (!bookmark.ready && bookmark.catchup + page.events.length > 500) {
      page = await this.replay.read(groupId);
      if (this.closed) return;
    }
    // A revocation can arrive while cache I/O is pending. Check again before sending.
    await this.authorize(groupId);
    if (this.closed) return;
    if (page.resync) {
      this.send({ type: 'resync_required', groupId, cursor: page.cursor, code: 'SNAPSHOT_REQUIRED' });
    } else {
      for (const event of page.events) this.send({ type: 'event', ...event });
      bookmark.catchup += page.events.length;
    }
    bookmark.cursor = page.cursor;
    if (!page.more && (!bookmark.ready || page.resync)) {
      this.send({ type: 'ready', groupId, cursor: page.cursor });
      bookmark.ready = true;
    }
  }
```

Capture the group bookmark and bound actor, then recheck session and actual membership for EVERY page/live batch. Read the next retained page. A catch-up exceeding 500 entries resets to the current head and requests a snapshot instead of retaining an unbounded backlog. A resync sends its head cursor; otherwise send ordered event metadata. Update the transport bookmark after sending; the client independently tracks application success. When caught up, send ready. Polling resumes from the same log and last cursor: events appended during a read remain available on the next pass, without a separate replay-to-live listener handoff.

### cleanup

```ts
/** Run once on any exit, including shutdown while a provider request is in flight. */
  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.expiryTimer);
    clearTimeout(this.pollTimer);
    clearInterval(this.heartbeat);
    this.bookmarks.clear();
    this.subscriptions.clear();
    this.finished();
  }
```

Mark closed once, cancel handshake/access/poll timers and the heartbeat interval and clear bookmarks/subscriptions. Queued/running work checks closed after awaits before sending a late grant. The finished callback removes the connection from the route-owned Set. Client account disposal separately protects against late UI callbacks.

## Read the atomic cache script

```ts
const update = `
local raw=redis.call('GET',KEYS[1])
local state=raw and cjson.decode(raw) or {generation=ARGV[1],last=0,floor=0,events={}}
local time=redis.call('TIME')
local now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
local ttl=tonumber(ARGV[2])
while #state.events>0 and state.events[1].at<=now-ttl do
  state.floor=table.remove(state.events,1).seq
end
if ARGV[3]=='append' then
  local duplicate=false
  for _,event in ipairs(state.events) do if event.id==ARGV[4] then duplicate=true end end
  if not duplicate then
    state.last=state.last+1
    table.insert(state.events,{id=ARGV[4],kind=ARGV[5],seq=state.last,at=now})
    while #state.events>tonumber(ARGV[6]) do state.floor=table.remove(state.events,1).seq end
  end
end
local body=cjson.encode(state)
if not raw or ARGV[3]=='append' then redis.call('SET',KEYS[1],body,'PX',ttl)
else redis.call('SET',KEYS[1],body,'KEEPTTL') end
return body`;
```

Lua runs inside Valkey without another command interleaving. GET loads this group document or initializes generation/last/floor/events. TIME uses the server clock so different application clocks cannot extend old entries. Remove expired entries in order, moving floor to the last removed position. Append only an unseen retained UUID, increment last once and trim to the maximum count. SET PX applies idle expiry on creation/append; a read uses KEEPTTL so polling does not keep an otherwise idle generation alive forever. Therefore a cache expiry/reset is visible as a new generation. Retention is both per-event age and maximum count. This bounded document implementation is simple for the current limits; large-scale performance, quotas and a future stream representation require measured load tests, not assumptions.


## Concrete timeline and exercises

Client applied G/E/10. Events 11 and 12 arrive while it is offline. A retained reconnect reads both in order, then tails 13 on a later pass. If floor became 15, bookmark 10 is expired: server sends resync at head 18; the client reloads its authorized snapshot and queues newer 19 while loading. A reset changes E, so even sequence 10 in a new generation cannot silently reuse the old cursor.

Explain-back: why must the membership check precede read? Why can a single shared consumer group fail to broadcast to two instances? Why is snapshot data reloaded rather than replaying old location positions? To change retention, update constructor bounds, real TTL tests and the documented client recovery expectation.
