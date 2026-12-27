import {
  validPoint,
  validShare,
  type LocationGatewayOptions,
  type ShareTransport,
  type StoredShare,
} from './transport';
import type { Position } from './controller';

/** What background delivery needs from the phone, passed in so tests can fake it. */
export interface BackgroundPorts {
  read(): Promise<StoredShare | undefined>;
  write(share: StoredShare): Promise<void>;
  clear(id?: string): Promise<void>;
  permission(): Promise<boolean>;
  stopNative(): Promise<void>;
}

// This dispatcher also runs after a headless Android task wakes JavaScript.
// Only consent/share metadata and a short-lived access token are persisted.
// Coordinates are never queued, cached or written to SecureStore.
/** Sends location points while the app is in the background, stopping at the first problem. */
export class BackgroundDelivery {
  private blocked = false;
  private revision = 0;
  private sending = false;
  private abort = new AbortController();
  private pendingStop?: StoredShare;

  /** Takes the phone functions and the server calls; the clock can be replaced in tests. */
  constructor(
    private ports: BackgroundPorts,
    private transport: Pick<ShareTransport, 'create' | 'point' | 'stop'>,
    private now = () => Date.now(),
    private gatewayOptions: LocationGatewayOptions = {},
  ) {}

  /** Allow sending for a newly consented share. */
  activate() {
    this.blocked = false;
    ++this.revision;
    this.abort = new AbortController();
  }

  /** Check the share is still valid, then send one point. */
  async deliver(point: Position) {
    if (this.blocked || this.sending) return;
    this.sending = true;
    const version = this.revision;

    try {
      const share = await this.ports.read();
      if (this.blocked || version !== this.revision) return;

      if (
        !share ||
        !share.background ||
        !validShare(share, this.now(), this.gatewayOptions) ||
        !await this.ports.permission()
      ) {
        await this.stop();
        return;
      }

      if (
        this.blocked ||
        version !== this.revision ||
        !validPoint(point, this.now()) ||
        point.timestamp < share.startedAt
      ) {
        return;
      }

      const next = { ...share, sequence: share.sequence + 1 };

      // Persist the sequence before sending: a lost HTTP response never reuses
      // a smaller sequence after a task restart. No point bytes are persisted.
      await this.ports.write(next);

      if (this.blocked || version !== this.revision) {
        await this.ports.clear(share.id);
        return;
      }

      if (!validShare(next, this.now(), this.gatewayOptions)) {
        await this.stop();
        return;
      }

      await this.transport.point(next, point, this.abort.signal);
    } catch {
      await this.stop();
    } finally {
      this.sending = false;
    }
  }

  /** Block sending at once and cancel the request in flight. */
  invalidate() {
    this.blocked = true;
    ++this.revision;
    this.abort.abort();
  }

  /** Stop collecting, erase the stored share and tell the server. */
  async stop() {
    this.invalidate();
    let share = this.pendingStop;

    try {
      share ??= await this.ports.read();
    } catch {
      /* Still stop native collection and clear storage. */
    }

    // Invalidate persisted consent before native/network work. If deletion
    // fails, still attempt native stop, retain retry state, and surface failure.
    let localFailure = false;

    try {
      await this.ports.clear(share?.id);
    } catch {
      localFailure = true;
    }

    try {
      await this.ports.stopNative();
    } catch {
      localFailure = true;
    }

    if (share) {
      this.pendingStop = share;

      try {
        await this.transport.stop(share);
        this.pendingStop = undefined;
      } catch {
        throw new Error('Collection stopped locally. Server stop still needs retry.');
      }
    }

    if (localFailure) throw new Error('Could not confirm local cleanup. Retry Stop sharing.');
  }
}
