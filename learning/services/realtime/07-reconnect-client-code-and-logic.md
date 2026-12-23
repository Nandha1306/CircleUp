# 07 · A05 shared reconnect client: code and logic

[Previous: Server replay](06-replay-server-code-and-logic.md) · [Index](README.md) · [Next: Platform integration](08-web-mobile-integration.md)

**Study goal:** Explain fresh ticket acquisition, cursor application, coalescing, cancellation and safe snapshot recovery with concrete values.

## Language before the state machine

A callback is a function supplied by the host: snapshot fetches data, apply commits it to UI, clear removes protected state. The split matters: snapshot may finish after logout, but this helper checks its epoch before calling apply. Promise.race waits for the first completion, here data or cancellation. AbortController asks fetch to cancel; an epoch is also needed because a callback may ignore that signal. finally always clears timers/listeners.

A closure retains variables such as epoch from the attempt that created it. generation++ invalidates every old closure without trusting the network to stop immediately. Optional chaining calls a callback only if supplied. Omit in the platform types means the wrapper supplies those omitted transport properties. An actorKey labels one user/session instance; it is not a token or authentication decision. Replace/close the instance on account change.

State order: disconnected → connecting → authenticating → subscribing → replaying/resyncing → live. A denied decision clears state and stops retries. Close disposes all in-memory group bookmarks. Each attempt obtains a new one-use ticket. Existing Identity refresh serialization stays in the host token provider.

## packages/realtime-client/protocol.ts

Incoming frames are untrusted bytes. TypeScript unions guide code after validation but do not validate JSON themselves.

[Open source](../../../packages/realtime-client/protocol.ts).

### Shapes before operations

```ts
export type ServerFrame = { type: 'authenticated' | 'heartbeat' } |
  { type: 'subscribed'; groupId: string; revision: string } |
  { type: 'unsubscribed'; groupId: string } |
  { type: 'error'; code: string } |
  { type: 'resync_required'; groupId: string; cursor: string; code: string } |
  { type: 'ready'; groupId: string; cursor: string } |
  { type: 'event'; groupId: string; cursor: string; id: string; kind: string };
```

Interfaces and unions describe shapes for TypeScript. They disappear at runtime; frame validators and storage checks still inspect actual values. Optional ? means absent is allowed; it does not mean a caller may bypass authorization.

### parseCursor

```ts
/** A cursor is group-bound and generation-bound; clients never invent the next bookmark. */
export function parseCursor(cursor: string): { groupId: string; generation: string; sequence: number } | undefined {
  const parts = cursor.split('/');
  if (parts.length !== 3 || !uuid.test(parts[0]) || !uuid.test(parts[1]) || !/^\d{1,16}$/.test(parts[2])) return;
  const sequence = Number(parts[2]);
  if (!Number.isSafeInteger(sequence)) return;
  return { groupId: parts[0].toLowerCase(), generation: parts[1].toLowerCase(), sequence };
}
```

Split the opaque cursor into exactly three pieces, validate UUIDs and a safe integer sequence and canonicalize UUID case. Group binding prevents accidentally applying one group bookmark to another; generation distinguishes cache lifetimes. No secret is encoded here and no membership is inferred from it.

### serverFrame

```ts
/** Validate network frames before they reach state changes or snapshot callbacks. */
export function serverFrame(body: string): ServerFrame {
  if (body.length > 8192) throw new Error('INVALID_SERVER_FRAME');
  const value = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_SERVER_FRAME');
  if (value.type === 'authenticated' || value.type === 'heartbeat') return { type: value.type };
  if (value.type === 'error' && typeof value.code === 'string' && value.code.length <= 80) return value;
  if (typeof value.groupId !== 'string' || !uuid.test(value.groupId)) throw new Error('INVALID_SERVER_FRAME');
  value.groupId = value.groupId.toLowerCase();
  if (value.type === 'subscribed' && typeof value.revision === 'string' && /^\d+$/.test(value.revision)) return value;
  if (value.type === 'unsubscribed') return value;
  const cursor = typeof value.cursor === 'string' ? parseCursor(value.cursor) : undefined;
  if (!cursor || cursor.groupId !== value.groupId) throw new Error('INVALID_SERVER_FRAME');
  if (value.type === 'ready') return value;
  if (value.type === 'resync_required' && typeof value.code === 'string') return value;
  if (value.type === 'event' && typeof value.id === 'string' && uuid.test(value.id) &&
      ['membership.changed', 'share.stopped', 'snapshot.changed'].includes(value.kind)) return value;
  throw new Error('INVALID_SERVER_FRAME');
}
```

Bound text size, parse JSON and require a supported shape. Validate group UUID/cursor binding, known invalidation kinds and business event UUID. Only validated frames reach the state machine. Unknown payloads fail and trigger a bounded fresh recovery; raw provider data is never applied to the UI.

## packages/realtime-client/client.ts

One client belongs to one actor/session. It has a bounded group Map, one transport, one retry/deadline pair, a cancellation controller and a serialized incoming queue.

[Open source](../../../packages/realtime-client/client.ts).

### Shapes before operations

```ts
export interface SocketTransport {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(body: string): void;
  close(): void;
}
```

```ts
export type ClientState = 'disconnected' | 'connecting' | 'authenticating' | 'subscribing' |
  'replaying' | 'resyncing' | 'live' | 'denied' | 'closed';
```

```ts
export interface ClientOptions {
  // This instance belongs to ONE verified user/session; replace it when the actor changes.
  actorKey: string;
  socketUrl: string;
  socket(url: string): SocketTransport;
  ticket(signal: AbortSignal): Promise<string>;
  snapshot(groupId: string, signal: AbortSignal): Promise<unknown>;
  apply(groupId: string, snapshot: unknown): void;
  clear(groupId: string): void;
  state?(state: ClientState): void;
  retryMs?: number;
}
```

```ts
interface GroupState { cursor?: string; received?: string; ready: boolean; sent: boolean }
```

Interfaces and unions describe shapes for TypeScript. They disappear at runtime; frame validators and storage checks still inspect actual values. Optional ? means absent is allowed; it does not mean a caller may bypass authorization.

### constructor

```ts
/** Reject accidentally shared actor instances and transport credentials in socket URLs. */
  constructor(private readonly options: ClientOptions) {
    const url = new URL(options.socketUrl);
    if (!options.actorKey || !['ws:', 'wss:'].includes(url.protocol) || url.search || url.username || url.password) {
      throw new Error('Invalid client configuration');
    }
    if (url.protocol === 'ws:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw new Error('Plaintext sockets are restricted to loopback development');
    }
  }
```

Validate actor key and credential-free socket URL. Require wss outside loopback development. The injected options contain transport/token/snapshot callbacks; no password, JWT signing key or new auth system is introduced. Do not let a host change users behind the same instance.

### connect

```ts
/** Idempotent connect starts one attempt; every attempt requests a fresh single-use ticket. */
  connect(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.open();
  }
```

Start only when stopped, making duplicate connect calls harmless. Mark active and begin the async attempt without blocking React rendering. The attempt still handles its own errors.

### subscribe

```ts
/** Register up to 32 groups and use only this actor's in-memory applied bookmark. */
  subscribe(groupId: string): void {
    groupId = groupId.toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(groupId)) throw new Error('Invalid group');
    if (this.groups.has(groupId)) return;
    if (this.groups.size >= 32) throw new Error('Subscription limit');
    this.groups.set(groupId, { ready: false, sent: false });
    if (this.authenticated) this.sendSubscription(groupId);
  }
```

Validate/canonicalize the UUID, avoid duplicate group state and cap at 32 groups. A fresh group has no bookmark and ready=false, requiring its first snapshot. If already authenticated, send its subscription immediately; otherwise authentication will enumerate groups later.

### unsubscribe

```ts
/** Invalidate an in-flight snapshot before clearing the protected UI state. */
  unsubscribe(groupId: string): void {
    groupId = groupId.toLowerCase();
    this.groups.delete(groupId);
    this.options.clear(groupId);
    if (this.authenticated) this.socket?.send(JSON.stringify({ type: 'unsubscribe', groupId }));
    if (this.pendingGroup === groupId) {
      clearTimeout(this.deadline);
      this.pendingGroup = undefined;
      for (const [id, group] of this.groups) if (!group.sent) { this.sendSubscription(id); break; }
    }
  }
```

Delete the exact group object first, then clear its UI and send unsubscribe if connected. A running snapshot holds the old object reference; drain will no longer find that object and cannot apply its result.

### open

```ts
/** Token acquisition and socket handshake have bounded deadlines and epoch cancellation. */
  private async open(): Promise<void> {
    this.detach();
    const epoch = this.generation;
    const signal = this.controller.signal;
    this.options.state?.('connecting');
    this.deadline = setTimeout(() => this.lost(epoch), 10_000);
    try {
      const ticket = await this.options.ticket(signal);
      if (this.stopped || epoch !== this.generation) return;
      if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new Error('Invalid ticket');
      const socket = this.options.socket(this.options.socketUrl);
      this.socket = socket;
      socket.onopen = () => {
        if (epoch !== this.generation) return;
        this.options.state?.('authenticating');
        socket.send(JSON.stringify({ type: 'authenticate', ticket }));
      };
      socket.onmessage = event => {
        if (epoch !== this.generation) return;
        try {
          if (typeof event.data !== 'string') throw new Error('Invalid frame');
          const message = serverFrame(event.data);
          clearTimeout(this.watchdog);
          this.watchdog = setTimeout(() => this.lost(epoch), 25_000);
          this.enqueue(message, epoch);
        } catch { this.lost(epoch, true); }
      };
      socket.onclose = () => this.lost(epoch);
      socket.onerror = () => this.lost(epoch);
    } catch (error) {
      if (epoch !== this.generation) return;
      if (error instanceof Error && 'status' in error && [401, 403].includes(Number(error.status))) this.deny();
      else this.lost(epoch);
    }
  }
```

Detach the old attempt, capture a new epoch/signal and start a ten-second acquisition/handshake deadline. Await a NEW one-use ticket. Ignore a late result if close/reconnect changed the epoch. Attach socket callbacks immediately after construction. Open sends authenticate; message validates text, renews a 25-second liveness watchdog and enqueues a checked frame; error/close share the epoch-guarded lost path. Safe HTTP 401/403 denies rather than retrying forever. Other failures back off. Browser/native socket factories supply the transport, not identity.

### enqueue

```ts
/** Consecutive invalidations may coalesce because each reloads an authoritative snapshot. */
  private enqueue(message: ServerFrame, epoch: number): void {
    if (message.type === 'heartbeat') return;
    if (message.type === 'error' && ['SUBSCRIPTION_DENIED', 'INVALID_SESSION', 'AUTHENTICATION_REQUIRED'].includes(message.code)) {
      this.deny();
      return;
    }
    if (message.type === 'event') {
      const group = this.groups.get(message.groupId);
      if (!group) return;
      const before = group.received ? parseCursor(group.received) : undefined;
      const next = parseCursor(message.cursor)!;
      if (!before || before.generation !== next.generation || next.sequence > before.sequence + 1) {
        this.lost(epoch, true);
        return;
      }
      if (next.sequence <= before.sequence) return;
      group.received = message.cursor;
      const tail = this.queue.at(-1);
      if (tail?.type === 'event' && tail.groupId === message.groupId) this.queue.pop();
    } else if (message.type === 'resync_required') {
      const group = this.groups.get(message.groupId);
      if (group) group.received = message.cursor;
    }
    if (this.queue.length >= 128) { this.lost(epoch, true); return; }
    this.queue.push(message);
    if (!this.draining) void this.drain(epoch);
  }
```

Ignore valid heartbeat frames after renewing liveness, and handle authorization denial immediately so an in-flight snapshot is cancelled. For events, check the cursor follows this group generation and received sequence. Drop old/duplicate positions; a forward gap restarts with snapshot recovery rather than adding arbitrary offsets. Record a received cursor separately from applied state. Consecutive queued invalidations for one group may collapse to the newest cursor because each reloads the full current snapshot, not a delta or external side effect. Mark resync boundaries before queuing later events. At 128 queued frames reset/reconnect instead of retaining unbounded work. Start one drain task. Heartbeats only renew liveness; they do not advance group bookmarks. Denials preempt a pending snapshot and clear protected state immediately.

### drain

```ts
/** Snapshot returns data; only this epoch may commit it to UI and advance the bookmark. */
  private async drain(epoch: number): Promise<void> {
    this.draining = true;
    try {
      while (this.queue.length && epoch === this.generation && !this.stopped) {
        const message = this.queue.shift()!;
        if (message.type === 'authenticated') {
          clearTimeout(this.deadline);
          this.authenticated = true;
          this.attempt = 0;
          this.options.state?.('subscribing');
          for (const group of this.groups.values()) {
            group.sent = false;
            group.ready = false;
          }
          for (const groupId of this.groups.keys()) this.sendSubscription(groupId);
        } else if (message.type === 'error') {
          if (['SUBSCRIPTION_DENIED', 'INVALID_SESSION', 'AUTHENTICATION_REQUIRED'].includes(message.code)) this.deny();
          else this.lost(epoch);
        } else if ('groupId' in message) {
          const group = this.groups.get(message.groupId);
          if (!group) continue;
          if (message.type === 'event' || message.type === 'resync_required') {
            if (message.type === 'resync_required') group.ready = false;
            this.options.state?.(message.type === 'event' ? 'replaying' : 'resyncing');
            const data = await this.load(message.groupId, epoch);
            if (epoch !== this.generation || this.groups.get(message.groupId) !== group || this.stopped) continue;
            this.options.apply(message.groupId, data);
            group.cursor = message.cursor;
            if (group.ready) this.options.state?.([...this.groups.values()].every(value => value.ready) ? 'live' : 'subscribing');
          } else if (message.type === 'ready') {
            if (group.cursor !== message.cursor) throw new Error('Unapplied replay boundary');
            group.ready = true;
            this.options.state?.([...this.groups.values()].every(value => value.ready) ? 'live' : 'subscribing');
            if (this.pendingGroup === message.groupId) {
              clearTimeout(this.deadline);
              this.pendingGroup = undefined;
              for (const [id, next] of this.groups) if (!next.sent) { this.sendSubscription(id); break; }
            }
          }
        }
      }
    } catch (error) {
      if (epoch === this.generation) {
        if (error instanceof Error && 'status' in error && [401, 403].includes(Number(error.status))) this.deny();
        else this.lost(epoch, true);
      }
    } finally {
      if (epoch === this.generation) this.draining = false;
    }
  }
```

Process frames in order. Authentication clears its deadline and sends all group subscriptions. A coded denial clears protected data. Event/resync frames await snapshot data, then check epoch, stopped state and group object identity BEFORE applying data and advancing cursor. A ready frame is accepted only if its boundary is already applied. A failed apply/snapshot leaves the bookmark unadvanced and triggers safe recovery; authorization failures stop retries. The final epoch guard prevents an old drain from changing a new drain flag. Live invalidations return the UI to live after their reload; initial replay waits for ready.

### load

```ts
/** Bound a hanging snapshot and propagate cancellation to the caller's fetch adapter. */
  private async load(groupId: string, epoch: number): Promise<unknown> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const parent = this.controller.signal;
    parent.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 5000);
    try {
      if (epoch !== this.generation || parent.aborted) throw new Error('Snapshot cancelled');
      const cancelled = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('Snapshot cancelled')), { once: true });
      });
      return await Promise.race([
        this.options.snapshot(groupId, controller.signal),
        cancelled,
      ]);
    } finally {
      clearTimeout(timer);
      parent.removeEventListener('abort', cancel);
    }
  }
```

Use a child AbortController and capture the parent signal. Link parent cancellation, start a five-second deadline and reject an obsolete epoch before invoking the host. Race the loader with an abort rejection so even a loader ignoring its signal cannot hang the queue forever. Clear timer/listener in finally. The loader must return data, not directly mutate UI; only apply receives a verified current-epoch result.

### sendSubscription

```ts
/** Resume from applied state, never a merely received but failed snapshot bookmark. */
  private sendSubscription(groupId: string): void {
    // Admit one new subscription at a time instead of overflowing the server's eight-frame queue.
    if (this.pendingGroup) return;
    const group = this.groups.get(groupId)!;
    if (group.sent) return;
    this.pendingGroup = groupId;
    group.sent = true;
    group.ready = false;
    group.received = group.cursor;
    this.socket?.send(JSON.stringify({ type: 'subscribe', groupId, ...(group.cursor ? { cursor: group.cursor } : {}) }));
    const epoch = this.generation;
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.lost(epoch, true), 30_000);
  }
```

Set ready=false and received to the last APPLIED bookmark, then send subscribe with that bookmark if present. Admit only one pending group, and set a 30-second subscription progress deadline. Ready/unsubscribe clears that deadline before admitting the next group. A received frame whose snapshot failed never becomes the reconnect cursor. The application treats cursor strings as opaque.

### lost

```ts
/** One jittered backoff timer replaces all obsolete socket/snapshot callbacks. */
  private lost(epoch: number, reset = false): void {
    if (epoch !== this.generation || this.stopped) return;
    this.detach();
    if (reset) for (const group of this.groups.values()) { group.cursor = undefined; group.received = undefined; }
    this.options.state?.('disconnected');
    const delay = Math.min(30_000, (this.options.retryMs ?? 500) * 2 ** Math.min(this.attempt++, 6));
    this.timer = setTimeout(() => void this.open(), delay + Math.floor(Math.random() * delay / 4));
  }
```

Ignore duplicate callbacks from old attempts or a stopped client. Detach before changing UI status. For gaps/failed recovery clear bookmarks so the next subscription requests a new snapshot. Compute capped exponential delay plus small jitter and install one timer. Unknown network failures retain applied state for normal replay; ticket requests still refresh each attempt. Backoff is bounded at 30 seconds, and close/denial stops it.

### deny

```ts
/** Denial must clear protected state and stop automatic retries. */
  private deny(): void {
    this.stopped = true;
    this.detach();
    for (const groupId of this.groups.keys()) this.options.clear(groupId);
    this.groups.clear();
    this.options.state?.('denied');
  }
```

Stop the client and detach transport/callbacks, clear each protected view and discard all group bookmarks. Membership failure is not a reason to keep replaying or hammering the server automatically.

### detach

```ts
/** Epoch invalidation makes late token, socket and snapshot results inert. */
  private detach(): void {
    this.generation++;
    this.controller.abort();
    this.controller = new AbortController();
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    clearTimeout(this.watchdog);
    this.authenticated = false;
    this.pendingGroup = undefined;
    this.queue = [];
    this.draining = false;
    if (this.socket) {
      this.socket.onopen = this.socket.onclose = this.socket.onerror = null;
      this.socket.onmessage = null;
      this.socket.close();
      this.socket = undefined;
    }
  }
```

Increment the epoch BEFORE abort/close callbacks can fire. Cancel old async work, clear retry, progress and liveness timers and the queue, reset flags, remove transport callbacks and close the socket. This makes delayed ticket/snapshot results inert without relying on cancellation support alone.

### close

```ts
/** Logout/account switch disposes this actor's entire client and in-memory cursors. */
  close(): void {
    this.stopped = true;
    this.detach();
    for (const groupId of this.groups.keys()) this.options.clear(groupId);
    this.groups.clear();
    this.options.state?.('closed');
  }
```

Use on logout, account switch or host disposal. Stop reconnecting, detach everything, clear each group view/bookmark and report closed. Create a new client for a different actor/session.

## Trace and exercises

Suppose applied cursor is 10, received cursor becomes 11 and snapshot(11) fails. The helper never claims 11 was applied. It reconnects with a fresh ticket and conservatively requests a new snapshot after recovery failure. If a snapshot for user A finishes after A logged out, epoch/object checks prevent apply from writing into user B’s screen. If invalidations 12–16 queue while a snapshot is loading, they may coalesce into a single reload for cursor 16 only after all their contiguous positions were validated.

Explain-back: why are received and applied different? Why must the loader return data instead of setting UI state itself? Why can invalidations coalesce while arbitrary business events cannot? Exercise: reject a snapshot once and inspect the next subscribe frame; it must not skip the failed application.
