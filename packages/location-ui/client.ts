import type { MemberSessionAccess } from '../member-ui/session';
import type { Snapshot } from './model';
import type { Position, ShareApi } from './sharing';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/** One group/session owns its in-flight requests; stopping cancels position writes first. */
export class LocationClient implements ShareApi {
  private sequence = 0;
  private pendingKey?: string;
  private arrivalAlerts = new Set<string>();
  private requests = new Set<AbortController>();
  private points = new Set<AbortController>();
  private disposed = false;
  private readonly base: string;

  /** Accept only HTTPS (or local HTTP) addresses and a valid group id. */
  constructor(
    private readonly group: string,
    origin: string,
    private readonly session: MemberSessionAccess,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (origin) {
      const url = new URL(origin);

      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/' ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      ) {
        throw new Error('A secure Location connection is required.');
      }
    }

    if (!uuid.test(group)) {
      throw new Error('Invalid group.');
    }

    this.base = origin.replace(/\/$/, '') + '/v1/groups/' + group + '/location';
  }

  /** One request with a 5 second limit, sent only while the same login is current. */
  private async request(path: string, method: string, body?: object, key?: string) {
    const stopping = method === 'DELETE';
    if (this.disposed && !stopping) throw new Error('Location view closed.');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 5000);

    if (!stopping) this.requests.add(abort);
    if (method === 'PUT') this.points.add(abort);

    try {
      const identity = this.session.identity;
      const token = await this.session.access(abort.signal);

      if (
        !identity ||
        this.session.identity?.userId !== identity.userId ||
        this.session.identity?.sessionId !== identity.sessionId ||
        token.startsWith('local-')
      ) {
        throw new Error('A current signed-in session is required.');
      }

      if (abort.signal.aborted) throw new Error('Location request cancelled.');
      // Native browser fetch requires the global receiver, not this client instance.
      const fetcher = this.fetcher;

      const response = await fetcher(this.base + path, {
        method,
        signal: abort.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

      if (!response.ok) {
        throw Object.assign(
          new Error(
            [401, 403].includes(response.status)
              ? 'Group access denied. Location cleared.'
              : 'Location unavailable. Please retry.',
          ),
          { status: response.status },
        );
      }

      return response.status === 204 ? undefined : await response.json();
    } finally {
      clearTimeout(timer);
      this.requests.delete(abort);
      this.points.delete(abort);
    }
  }

  /** Read the group's current shares and pins. */
  async read(): Promise<Snapshot> {
    const result = await this.request('', 'GET');

    if (!result || !Array.isArray(result.shares) || !Array.isArray(result.pins)) {
      throw new Error('Location snapshot unavailable.');
    }

    return result;
  }

  /** Start a share; a retry reuses the same key. */
  async start(
    group: string,
    seconds: number,
    arrivalAlert?: { pinId: string; consent: true },
  ) {
    if (group !== this.group) throw new Error('Location group changed.');
    this.pendingKey ??= 'location-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    const result = await this.request(
      '/shares',
      'POST',
      { durationSeconds: seconds, ...(arrivalAlert ? { arrivalAlert } : {}) },
      this.pendingKey,
    );
    this.pendingKey = undefined;
    if (arrivalAlert && typeof result.id === 'string') this.arrivalAlerts.add(result.id);
    return result;
  }

  /** Send one position with a number that only goes up. */
  async point(group: string, share: string, point: Position) {
    if (group !== this.group || !uuid.test(share)) throw new Error('Location group or share changed.');
    this.sequence = Math.max(this.sequence + 1, Date.now());

    await this.request('/shares/' + share + '/point', 'PUT', {
      latitude: point.latitude,
      longitude: point.longitude,
      capturedAt: new Date(point.timestamp).toISOString(),
      sequence: this.sequence,
      ...(this.arrivalAlerts.has(share) && point.accuracyMeters !== undefined
        ? { accuracyMeters: point.accuracyMeters }
        : {}),
    });
  }

  /** Cancel position uploads first, then end the share. */
  async stop(group: string, share: string) {
    if (group !== this.group || !uuid.test(share)) throw new Error('Location group or share changed.');
    this.points.forEach(controller => controller.abort());
    await this.request('/shares/' + share, 'DELETE');
    this.arrivalAlerts.delete(share);
  }

  /** Revoke only the optional alert while keeping the timed share active. */
  async revokeArrivalAlert(group: string, share: string) {
    if (group !== this.group || !uuid.test(share)) throw new Error('Location group or share changed.');
    await this.request('/shares/' + share + '/arrival-alert', 'DELETE');
    this.arrivalAlerts.delete(share);
  }

  /** Drop a pin at a shared position. */
  async pin(position: { latitude: number; longitude: number }) {
    await this.request(
      '/pins',
      'POST',
      { ...position, label: 'Shared position pin' },
      'pin-' + Date.now() + '-' + Math.random().toString(36).slice(2),
    );
  }

  /** Cancel every request still running. */
  close() {
    this.disposed = true;
    this.requests.forEach(controller => controller.abort());
  }
}
