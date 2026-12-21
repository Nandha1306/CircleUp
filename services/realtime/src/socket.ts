import type { WebSocket, RawData } from 'ws';
import { RealtimeError, uuid, type Actor } from './auth.js';
import type { TicketService } from './tickets.js';
import type { MembershipProvider } from './membership.js';

type Frame = { type: 'authenticate'; ticket: string } |
  { type: 'subscribe'; groupId: string; cursor?: string } |
  { type: 'unsubscribe'; groupId: string };

/** Validate exact wire shapes before a frame can mutate connection state. */
export function frame(body: string): Frame {
  let value;
  try { value = JSON.parse(body); } catch { throw new RealtimeError(400, 'INVALID_FRAME'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RealtimeError(400, 'INVALID_FRAME');
  const allowed = value.type === 'authenticate' ? ['type', 'ticket'] : ['type', 'groupId', 'cursor'];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new RealtimeError(400, 'INVALID_FRAME');
  if (value.type === 'authenticate' && typeof value.ticket === 'string' && value.ticket.length === 43) return value;
  if (['subscribe', 'unsubscribe'].includes(value.type) && typeof value.groupId === 'string' && uuid.test(value.groupId)) {
    if (value.type === 'unsubscribe' && value.cursor !== undefined) throw new RealtimeError(400, 'INVALID_FRAME');
    if (value.cursor !== undefined && (typeof value.cursor !== 'string' || !/^\d{1,20}-\d{1,20}$/.test(value.cursor))) {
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

  /** Register listeners immediately and start the deadline before awaiting external providers. */
  constructor(
    private readonly socket: WebSocket,
    private readonly tickets: TicketService,
    private readonly membership: MembershipProvider,
    private readonly finished: () => void,
    handshakeMs = 5000,
  ) {
    this.timer = setTimeout(() => this.fail('AUTHENTICATION_TIMEOUT', 1008), handshakeMs);
    // Install listeners synchronously, before ticket/storage awaits can lose a frame.
    socket.on('message', (data, binary) => this.enqueue(data, binary));
    socket.once('close', () => this.cleanup());
    socket.once('error', () => this.cleanup());
  }

  /** Reject overload rather than retaining an unbounded backlog of asynchronous RPCs. */
  private enqueue(data: RawData, binary: boolean): void {
    if (this.closed) return;
    if (binary || Buffer.byteLength(data.toString()) > 4096 || this.queued >= 8) {
      this.fail('INVALID_FRAME', 1008);
      return;
    }
    this.queued++;
    this.chain = this.chain.then(async () => {
      if (!this.closed) await this.handle(frame(data.toString()));
    }).catch(error => {
      const code = error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';
      this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
    }).finally(() => { this.queued--; });
  }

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
    if (message.cursor !== undefined) {
      // A05 supplies history; this explicit outcome never pretends a cursor was replayed.
      this.send({ type: 'resync_required', groupId: message.groupId, code: 'REPLAY_UNAVAILABLE' });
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
    this.subscriptions.clear();
    this.finished();
  }

  /** Stop accepting work and free local state when Fastify shuts down. */
  close(): void {
    this.socket.terminate();
    this.cleanup();
  }
}
