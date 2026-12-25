import type { WebSocket, RawData } from 'ws';
import { randomUUID } from 'node:crypto';
import { RealtimeError, uuid, type Actor } from './auth.js';
import type { TicketService } from './tickets.js';
import type { Membership, MembershipProvider } from './membership.js';
import { parseCursor, type ReplayStore } from './replay.js';

/** The three messages a client may send. */
type Frame =
   { type: 'authenticate'; ticket: string }
  | { type: 'subscribe'; groupId: string; cursor?: string }
  | { type: 'unsubscribe'; groupId: string };

/** Validate exact wire shapes before a frame can mutate connection state. */
export function frame(body: string): Frame {
  let value;

  try {
    value = JSON.parse(body);
  } catch {
    throw new RealtimeError(400, 'INVALID_FRAME');
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RealtimeError(400, 'INVALID_FRAME');
  }

  const allowed =
    value.type === 'authenticate' ? ['type', 'ticket'] : ['type', 'groupId', 'cursor'];

  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw new RealtimeError(400, 'INVALID_FRAME');
  }

  if (
    value.type === 'authenticate' &&
    typeof value.ticket === 'string' &&
    value.ticket.length === 43
  ) {
    return value;
  }

  if (
    ['subscribe', 'unsubscribe'].includes(value.type) &&
    typeof value.groupId === 'string' &&
    uuid.test(value.groupId)
  ) {
    value.groupId = value.groupId.toLowerCase();

    if (value.type === 'unsubscribe' && value.cursor !== undefined) {
      throw new RealtimeError(400, 'INVALID_FRAME');
    }

    if (
      value.cursor !== undefined &&
      (typeof value.cursor !== 'string' ||
        value.cursor.length > 120 ||
        !parseCursor(value.cursor) && !/^\d{1,20}-\d{1,20}$/.test(value.cursor)))
     {
      throw new RealtimeError(400, 'INVALID_FRAME');
    }

    return value;
  }

  throw new RealtimeError(400, 'INVALID_FRAME');
}

/** One connection owns its actor, subscriptions and a bounded serialized message queue. */
export class SocketConnection {
  readonly subscriptions = new Set<string>();
  private actor?: Actor;
  private closed = false;
  private queued = 0;
  private chain = Promise.resolve();
  private readonly timer: NodeJS.Timeout;
  private expiryTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private readonly heartbeat: NodeJS.Timeout;

  private readonly bookmarks = new Map<
    string,
    {
      cursor?: string;
      catchup: number;
      ready: boolean;
      policies?: string[];
    }
  >();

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

  /** Reject overload rather than retaining an unbounded backlog of asynchronous RPCs. */
  private enqueue(data: RawData, binary: boolean): void {
    if (this.closed) return;

    if (binary || Buffer.byteLength(data.toString()) > 4096 || this.queued >= 8) {
      this.fail('INVALID_FRAME', 1008);
      return;
    }

    this.queued++;

    this.chain = this.chain
      .then(async () => {
        if (!this.closed) await this.handle(frame(data.toString()));
      })
      .catch(error => {
        const code =
          error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';

        this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
      })
      .finally(() => {
        this.queued--;
      });
  }

  /** Authenticate once, then authorize every subscription/replay request with a fresh RPC. */
  private async handle(message: Frame): Promise<void> {
    if (!this.actor) {
      if (message.type !== 'authenticate') {
        throw new RealtimeError(401, 'AUTHENTICATION_REQUIRED');
      }

      const actor = await this.tickets.consume(message.ticket);

      if (this.closed) return;
      this.actor = actor;
      clearTimeout(this.timer);

      this.expiryTimer = setTimeout(
        () => this.fail('INVALID_SESSION', 1008),
        Math.max(1, actor.expiresAt - Date.now())
      );

      this.send({ type: 'authenticated' });

      return;
    }

    if (message.type === 'authenticate') {
      throw new RealtimeError(400, 'ALREADY_AUTHENTICATED');
    }

    if (message.type === 'unsubscribe') {
      this.subscriptions.delete(message.groupId);
      this.bookmarks.delete(message.groupId);
      this.send({ type: 'unsubscribed', groupId: message.groupId });

      return;
    }

    await this.tickets.active(this.actor);
    const decision = await this.membership.check(message.groupId, this.actor.userId);

    if (this.closed) return;

    if (
      decision.active !== true ||
      ![1, 2].includes(decision.role) ||
      decision.groupFeaturesAvailable !== true ||
      !/^\d+$/.test(String(decision.revision))
    ) {
      throw new RealtimeError(403, 'SUBSCRIPTION_DENIED');
    }

    if (this.subscriptions.size >= 32 && !this.subscriptions.has(message.groupId)) {
      throw new RealtimeError(429, 'SUBSCRIPTION_LIMIT');
    }

    this.subscriptions.add(message.groupId);

    this.send({
      type: 'subscribed',
      groupId: message.groupId,
      revision: String(decision.revision)
    });

    if (this.replay) {
      this.bookmarks.set(message.groupId, {
        cursor: message.cursor,
        catchup: 0,
        ready: false
      });

      await this.deliver(message.groupId);
    } else if (message.cursor !== undefined) {
      // A05 supplies history; this explicit outcome never pretends a cursor was replayed.
      this.send({
        type: 'resync_required',
        groupId: message.groupId,
        code: 'REPLAY_UNAVAILABLE'
      });
    }
  }

  /** Poll the same ordered log for catch-up and live work; there is no listener handoff gap. */
  private schedule(): void {
    if (this.closed) return;

    this.pollTimer = setTimeout(() => {
      if (this.closed) return;

      if (this.queued >= 8) {
        this.schedule();
        return;
      }

      this.queued++;

      this.chain = this.chain
        .then(async () => {
          // Idle and legacy sockets must observe revocation too, on every instance.
          if (this.actor) await this.tickets.active(this.actor);

          for (const groupId of this.subscriptions) {
            if (this.closed) break;

            if (this.replay) {
              await this.deliver(groupId);
            } else {
              await this.authorize(groupId);
            }
          }
        })
        .catch(error => {
          const code =
            error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';

          this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
        })
        .finally(() => {
          this.queued--;
          this.schedule();
        });
    }, this.pollMs);
  }

  /** Ask the owner rather than trusting a cached membership or invalidation notification. */
  private async authorize(groupId: string): Promise<Membership | undefined> {
    if (!this.actor || this.closed) return;
    await this.tickets.active(this.actor);
    const decision = await this.membership.check(groupId, this.actor.userId);

    if (
      !decision.active ||
      ![1, 2].includes(decision.role) ||
      !decision.groupFeaturesAvailable
    ) {
      throw new RealtimeError(403, 'SUBSCRIPTION_DENIED');
    }

    return decision;
  }

  /** Reauthorize every batch, then advance only through contiguous retained pages. */
  private async deliver(groupId: string): Promise<void> {
    const bookmark = this.bookmarks.get(groupId);

    if (!bookmark || !this.actor || !this.replay || this.closed) return;
    const decision = await this.authorize(groupId);

    if (this.closed) return;

    if (decision && this.replay.policyEvents && this.replay.append) {
      const events = await this.replay.policyEvents(
        decision.region,
        decision.organizationId
      );

      if (JSON.stringify(events) !== JSON.stringify(bookmark.policies)) {
        // Appending to the existing group log preserves cursor and snapshot recovery semantics.
        for (const id of events) {
          await this.replay.append(groupId, id, 'snapshot.changed');
        }

        if (bookmark.policies && events.length < bookmark.policies.length) {
          await this.replay.append(groupId, randomUUID(), 'snapshot.changed');
        }

        bookmark.policies = events;
      }
    }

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
      this.send({
        type: 'resync_required',
        groupId,
        cursor: page.cursor,
        code: 'SNAPSHOT_REQUIRED'
      });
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

  /** Bound outgoing buffering before handing a frame to the socket library. */
  private send(value: object): void {
    if (this.closed || this.socket.readyState !== 1) return;

    if (this.socket.bufferedAmount > 65_536) {
      this.socket.terminate();
      this.cleanup();
      return;
    }

    this.socket.send(JSON.stringify(value));
  }

  /** Safe coded errors are followed by immediate termination to bound closing resources. */
  private fail(code: string, closeCode: number): void {
    if (this.closed) return;
    this.send({ type: 'error', code });
    this.socket.close(closeCode, code);
    this.socket.terminate();
    this.cleanup();
  }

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

  /** Stop accepting work and free local state when Fastify shuts down. */
  close(): void {
    this.socket.terminate();
    this.cleanup();
  }
}
