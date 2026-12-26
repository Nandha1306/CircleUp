import type { ArrivalAlertRequest } from './arrival-consent';

/** A share the server has created. */
export interface ShareSession {
  id: string;
  endsAt: string;
}

/** One location reading from the phone. */
export interface Position {
  latitude: number;
  longitude: number;
  timestamp: number;
  accuracyMeters?: number;
}

/** The phone features used for sharing. */
export interface LocationBridge {
  available(): Promise<boolean>;
  permission(background: boolean): Promise<boolean>;
  requestPermission(background: boolean): Promise<boolean>;
  start(background: boolean, onPoint: (point: Position) => Promise<void>): Promise<void>;
  stop(): Promise<void>;
}

/** The server calls used for sharing. */
export interface ShareApi {
  start(
    group: string,
    seconds: number,
    arrivalAlert?: ArrivalAlertRequest,
  ): Promise<ShareSession>;
  point(group: string, share: string, point: Position): Promise<void>;
  stop(group: string, share: string): Promise<void>;
}

const safeStartErrors = new Set([
  'Verified Location integration is not available yet.',
  'Confirm a group and sharing duration.',
  'Stop the current share first.',
  'Location permission is required.',
  'Sign in again before starting this share.',
  'Session expired. Sign in again.',
  'Choose a sharing duration up to five minutes.',
  'Location sharing is unavailable. Collection stopped.',
]);

/** Keep useful app guidance while hiding native/provider details from the screen. */
export function locationStartErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : '';
  return safeStartErrors.has(message)
    ? message
    : 'Sharing could not start. Keep CircleUp open until Sharing is on, then try again.';
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

// Each generation identifies one consent. Delayed callbacks from an earlier
// consent are ignored immediately, including while a network stop is pending.
/** Runs one consented location share from start to stop. */
export class SharingController {
  private generation = 0;
  private session?: { group: string; share: ShareSession; background: boolean };
  private expiry?: ReturnType<typeof setTimeout>;
  private busy = false;
  private requestedBackground = false;
  state: 'stopped' | 'starting' | 'sharing' | 'stop-pending' = 'stopped';

  /** Takes the phone bridge, the server calls and whether a verified gateway is configured. */
  constructor(
    private bridge: LocationBridge,
    private api: ShareApi,
    private verifiedGateway: boolean,
    private now = () => Date.now(),
  ) {}

  /** Ask permission, create the share and send points until it expires. */
  async start(
    group: string,
    seconds: number,
    background: boolean,
    consent: boolean,
    arrivalAlert?: ArrivalAlertRequest,
  ) {
    if (!this.verifiedGateway) throw new Error('Verified Location integration is not available yet.');

    if (
      !consent ||
      !Number.isInteger(seconds) ||
      seconds < 60 ||
      seconds > 28800 ||
      !uuid.test(group) ||
      (arrivalAlert && (!uuid.test(arrivalAlert.pinId) || arrivalAlert.consent !== true))
    ) {
      throw new Error('Confirm a group and sharing duration.');
    }

    if (this.busy || this.session || this.state === 'stop-pending') {
      throw new Error('Stop the current share first.');
    }

    this.busy = true;
    this.state = 'starting';
    this.requestedBackground = background;
    const version = ++this.generation;

    try {
      if (!await this.bridge.available() || !await this.bridge.requestPermission(background)) {
        throw new Error('Location permission is required.');
      }

      if (version !== this.generation) return;
      const created = await this.api.start(group, seconds, arrivalAlert);

      if (!uuid.test(created.id)) throw new Error('Invalid share response.');
      // Remember a server-created ID before validating lifetime so even an
      // invalid response can be cancelled without starting native collection.
      this.session = { group, share: created, background };
      const end = Date.parse(created.endsAt);

      if (version !== this.generation) {
        await this.stop();
        return;
      }

      if (!Number.isFinite(end) || end <= this.now() || end > this.now() + seconds * 1000 + 5000) {
        throw new Error('Invalid share response.');
      }

      const admittedAt = this.now();

      // Runs for every new location reading.
      await this.bridge.start(background, async point => {
        if (version !== this.generation || !this.session) return;

        try {
          if (this.now() >= end || !await this.bridge.permission(background)) {
            await this.stop();
            return;
          }

          if (version !== this.generation || !this.session) return;

          if (this.now() >= end) {
            await this.stop();
            return;
          }

          if (
            point.timestamp < admittedAt ||
            !Number.isFinite(point.latitude) ||
            !Number.isFinite(point.longitude) ||
            Math.abs(point.latitude) > 90 ||
            Math.abs(point.longitude) > 180 ||
            !Number.isFinite(point.timestamp) ||
            Math.abs(this.now() - point.timestamp) > 60000
          ) {
            return;
          }

          await this.api.point(group, created.id, point);
        } catch {
          await this.stop();
        }
      });

      if (version !== this.generation) {
        await this.bridge.stop();
        return;
      }

      this.state = 'sharing';

      this.expiry = setTimeout(
        () => {
          void this.stop();
        },
        Math.max(0, end - this.now()),
      );
    } catch (error) {
      if (version === this.generation) await this.stop();
      throw error;
    } finally {
      this.busy = false;
    }
  }

  /** Stop sharing if location permission was taken away. */
  async checkPermission() {
    if (!this.session) return;

    try {
      if (!await this.bridge.permission(this.session.background)) await this.stop();
    } catch {
      await this.stop();
    }
  }

  /** A share without background consent ends when the app leaves the screen. */
  async backgrounded() {
    if (
      (this.session && !this.session.background) ||
      (this.state === 'starting' && !this.requestedBackground)
    ) {
      await this.stop();
    }
  }

  /** Stop locally first, then on the server; "stop-pending" means it must be retried. */
  async stop() {
    ++this.generation;
    clearTimeout(this.expiry);
    let failed = false;

    try {
      await this.bridge.stop();
    } catch {
      failed = true;
    }

    const current = this.session;

    if (current) {
      try {
        await this.api.stop(current.group, current.share.id);
        if (!failed) this.session = undefined;
      } catch {
        failed = true;
      }
    }

    this.state = failed ? 'stop-pending' : 'stopped';
  }
}
