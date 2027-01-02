import { parseCursor, serverFrame, type ServerFrame } from './protocol.js';

/** The WebSocket features the client needs, so browser and native can both supply them. */
export interface SocketTransport {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(body: string): void;
  close(): void;
}

/** Connection status reported to the UI. */
export type ClientState =
   'disconnected'
  | 'connecting'
  | 'authenticating'
  | 'subscribing'
  | 'replaying'
  | 'resyncing'
  | 'live'
  | 'denied'
  | 'closed';

/** What the host app supplies: URL, ticket source, and how to load and apply data. */
export interface ClientOptions {
  // This instance belongs to ONE verified user/session; replace it when the actor changes.
  actorKey: string;
  socketUrl: string;
  socket(url: string): SocketTransport;
  ticket(signal: AbortSignal): Promise<string>;
  snapshot(groupId: string, signal: AbortSignal): Promise<unknown>;
  apply(groupId: string, snapshot: unknown): void;
  clear(groupId: string): void;
  /** Only the chat changed. Without this, a chat message reloads the whole snapshot. */
  chat?(groupId: string): void;
  state?(state: ClientState): void;
  retryMs?: number;
}

/** Progress of one group subscription. */
interface GroupState {
  cursor?: string;
  received?: string;
  ready: boolean;
  sent: boolean;
}

/** Share lifecycle/recovery logic across browser and native transports without owning login refresh. */
export class RealtimeClient {
  private readonly groups = new Map<string, GroupState>();
  private socket?: SocketTransport;
  private controller = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private attempt = 0;
  /** Token renewals tried since the last accepted connection. */
  private renewals = 0;
  private stopped = true;
  private authenticated = false;
  private pendingGroup?: string;
  private queue: ServerFrame[] = [];
  private draining = false;

  /** Reject accidentally shared actor instances and transport credentials in socket URLs. */
  constructor(private readonly options: ClientOptions) {
    const url = new URL(options.socketUrl);

    if (
      !options.actorKey ||
      !['ws:', 'wss:'].includes(url.protocol) ||
      url.search ||
      url.username ||
      url.password
    ) {
      throw new Error('Invalid client configuration');
    }

    if (
      url.protocol === 'ws:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
      throw new Error('Plaintext sockets are restricted to loopback development');
    }
  }

  /** Idempotent connect starts one attempt; every attempt requests a fresh single-use ticket. */
  connect(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.open();
  }

  /** Register up to 32 groups and use only this actor's in-memory applied bookmark. */
  subscribe(groupId: string): void {
    groupId = groupId.toLowerCase();

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(groupId)) {
      throw new Error('Invalid group');
    }

    if (this.groups.has(groupId)) return;
    if (this.groups.size >= 32) throw new Error('Subscription limit');
    this.groups.set(groupId, { ready: false, sent: false });
    if (this.authenticated) this.sendSubscription(groupId);
  }

  /** Invalidate an in-flight snapshot before clearing the protected UI state. */
  unsubscribe(groupId: string): void {
    groupId = groupId.toLowerCase();
    this.groups.delete(groupId);
    this.options.clear(groupId);

    if (this.authenticated) {
      this.socket?.send(JSON.stringify({ type: 'unsubscribe', groupId }));
    }

    if (this.pendingGroup === groupId) {
      clearTimeout(this.deadline);
      this.pendingGroup = undefined;

      for (const [id, group] of this.groups)
        if (!group.sent) {
          this.sendSubscription(id);
          break;
        }
    }
  }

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
        } catch {
          this.lost(epoch, true);
        }
      };

      socket.onclose = () => this.lost(epoch);
      socket.onerror = () => this.lost(epoch);
    } catch (error) {
      if (epoch !== this.generation) return;

      if (
        error instanceof Error &&
        'status' in error &&
        [401, 403].includes(Number(error.status))
      ) {
        // The phone's clock can count the old token as valid a moment longer than the server.
        if (error.status === 401 && this.renewals === 1) this.renew(epoch);
        else this.deny();
      } else {
        this.lost(epoch);
      }
    }
  }

  /** Consecutive invalidations may coalesce because each reloads an authoritative snapshot. */
  private enqueue(message: ServerFrame, epoch: number): void {
    if (message.type === 'heartbeat') return;

    if (message.type === 'error' && message.code === 'INVALID_SESSION') {
      this.renew(epoch);
      return;
    }

    if (
      message.type === 'error' &&
      ['SUBSCRIPTION_DENIED', 'AUTHENTICATION_REQUIRED'].includes(message.code)
    ) {
      this.deny();
      return;
    }

    if (message.type === 'event') {
      const group = this.groups.get(message.groupId);

      if (!group) return;
      const before = group.received ? parseCursor(group.received) : undefined;
      const next = parseCursor(message.cursor)!;

      if (
        !before ||
        before.generation !== next.generation ||
        next.sequence > before.sequence + 1
      ) {
        this.lost(epoch, true);
        return;
      }

      if (next.sequence <= before.sequence) return;
      group.received = message.cursor;
      const tail = this.queue.at(-1);

      if (tail?.type === 'event' && tail.groupId === message.groupId) {
        this.queue.pop();
        // A chat message must not hide a change that still needs the full reload.
        if (message.kind === 'chat.changed') message = { ...message, kind: tail.kind };
      }
    } else if (message.type === 'resync_required') {
      const group = this.groups.get(message.groupId);
      if (group) group.received = message.cursor;
    }

    if (this.queue.length >= 128) {
      this.lost(epoch, true);
      return;
    }

    this.queue.push(message);
    if (!this.draining) void this.drain(epoch);
  }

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
          this.renewals = 0;
          this.options.state?.('subscribing');

          for (const group of this.groups.values()) {
            group.sent = false;
            group.ready = false;
          }

          for (const groupId of this.groups.keys()) this.sendSubscription(groupId);
        } else if (message.type === 'error') {
          // Refusals and ended sessions were already handled before queueing.
          this.lost(epoch);
        } else if ('groupId' in message) {
          const group = this.groups.get(message.groupId);
          if (!group) continue;

          if (message.type === 'event' || message.type === 'resync_required') {
            if (message.type === 'event' && message.kind === 'chat.changed' && this.options.chat) {
              this.options.chat(message.groupId);
              group.cursor = message.cursor;
              continue;
            }

            if (message.type === 'resync_required') group.ready = false;
            this.options.state?.(message.type === 'event' ? 'replaying' : 'resyncing');
            const data = await this.load(message.groupId, epoch);

            if (
              epoch !== this.generation ||
              this.groups.get(message.groupId) !== group ||
              this.stopped
            ) {
              continue;
            }

            this.options.apply(message.groupId, data);
            group.cursor = message.cursor;

            if (group.ready) {
              this.options.state?.(
                [...this.groups.values()].every(value => value.ready)
                  ? 'live'
                  : 'subscribing'
              );
            }
          } else if (message.type === 'ready') {
            if (group.cursor !== message.cursor) {
              throw new Error('Unapplied replay boundary');
            }

            group.ready = true;

            this.options.state?.(
              [...this.groups.values()].every(value => value.ready)
                ? 'live'
                : 'subscribing'
            );

            if (this.pendingGroup === message.groupId) {
              clearTimeout(this.deadline);
              this.pendingGroup = undefined;

              for (const [id, next] of this.groups)
                if (!next.sent) {
                  this.sendSubscription(id);
                  break;
                }
            }
          }
        }
      }
    } catch (error) {
      if (epoch === this.generation) {
        if (
          error instanceof Error &&
          'status' in error &&
          [401, 403].includes(Number(error.status))
        ) {
          this.deny();
        } else {
          this.lost(epoch, true);
        }
      }
    } finally {
      if (epoch === this.generation) this.draining = false;
    }
  }

  /** Bound a hanging snapshot and propagate cancellation to the caller's fetch adapter. */
  private async load(groupId: string, epoch: number): Promise<unknown> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const parent = this.controller.signal;

    parent.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 5000);

    try {
      if (epoch !== this.generation || parent.aborted) {
        throw new Error('Snapshot cancelled');
      }

      const cancelled = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error('Snapshot cancelled')),
          { once: true }
        );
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

    this.socket?.send(
      JSON.stringify({
        type: 'subscribe',
        groupId,
        ...(group.cursor ? { cursor: group.cursor } : {})
      })
    );

    const epoch = this.generation;

    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.lost(epoch, true), 30_000);
  }

  /** One jittered backoff timer replaces all obsolete socket/snapshot callbacks. */
  private lost(epoch: number, reset = false): void {
    if (epoch !== this.generation || this.stopped) return;
    this.detach();

    if (reset)
      for (const group of this.groups.values()) {
        group.cursor = undefined;
        group.received = undefined;
      }

    this.options.state?.('disconnected');

    const delay = Math.min(
      30_000,
      (this.options.retryMs ?? 500) * 2 ** Math.min(this.attempt++, 6)
    );

    this.timer = setTimeout(
      () => void this.open(),
      delay + Math.floor(Math.random() * delay / 4)
    );
  }

  /**
   * The server ends a connection when its access token runs out, which happens to every member.
   * Reconnect with a renewed token and keep the circle open. A signed-out or revoked session
   * gets no new ticket, so the next attempts end in deny().
   */
  private renew(epoch: number): void {
    this.renewals++;
    this.lost(epoch);
  }

  /** Denial must clear protected state and stop automatic retries. */
  private deny(): void {
    this.stopped = true;
    this.detach();
    for (const groupId of this.groups.keys()) this.options.clear(groupId);
    this.groups.clear();
    this.options.state?.('denied');
  }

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

  /** Logout/account switch disposes this actor's entire client and in-memory cursors. */
  close(): void {
    this.stopped = true;
    this.detach();
    for (const groupId of this.groups.keys()) this.options.clear(groupId);
    this.groups.clear();
    this.options.state?.('closed');
  }
}
