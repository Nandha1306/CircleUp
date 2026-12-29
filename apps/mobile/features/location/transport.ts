import type { Position } from './controller';
import type { ArrivalAlertRequest } from './arrival-consent';

/** An access token and when it expires. */
export interface Credential {
  token: string;
  expiresAt: number;
}

/** What is saved about an active share so a background task can continue it. */
export interface StoredShare {
  group: string;
  gateway: string;
  startedAt: number;
  id: string;
  endsAt: number;
  token: string;
  tokenExpiresAt: number;
  sequence: number;
  background: boolean;
  arrivalAlertEnabled?: boolean;
}

export interface SavedLocationPin {
  id: string;
  label: string;
  expiresAt: string;
}

/** What the start screen needs: active pins, and whether this circle is a school class. */
export interface ShareChoices {
  school: boolean;
  pins: SavedLocationPin[];
}

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Explicit build-time exception for USB tests against the local HTTPS gateway. */
export interface LocationGatewayOptions {
  development?: boolean;
  usbTest?: boolean;
}

// Configuration permits a ready gateway, with loopback reserved for explicit
// debug USB tests. It never falls back to demo identities or stored URLs.
export function locationGateway(
  mode?: string,
  endpoint?: string,
  ready?: string,
  options: LocationGatewayOptions = {},
) {
  if (mode !== 'gateway' || ready !== '1' || !endpoint) return undefined;

  try {
    const url = new URL(endpoint);

    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    const usbLocalAllowed = options.development === true && options.usbTest === true;

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname.replace(/\/$/, '') !== '/v1' ||
      (local && (!usbLocalAllowed || url.port !== '18444')) ||
      ['[::1]', '10.0.2.2'].includes(url.hostname)
    ) {
      return undefined;
    }

    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

/** Check a stored share is complete, unexpired and no longer than about five minutes. */
export function validShare(
  value: StoredShare,
  now: number,
  options: LocationGatewayOptions = {},
) {
  return !!value &&
    uuid.test(value.group) &&
    uuid.test(value.id) &&
    typeof value.gateway === 'string' &&
    locationGateway('gateway', value.gateway, '1', options) === value.gateway &&
    Number.isFinite(value.startedAt) &&
    value.startedAt <= now &&
    value.endsAt <= value.startedAt + 305_000 &&
    typeof value.token === 'string' &&
    value.token.length >= 16 &&
    value.token.length <= 4096 &&
    !value.token.startsWith('local-') &&
    Number.isFinite(value.endsAt) &&
    value.endsAt > now &&
    value.endsAt <= now + 305_000 &&
    Number.isFinite(value.tokenExpiresAt) &&
    value.tokenExpiresAt > now &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence >= 0 &&
    typeof value.background === 'boolean' &&
    (value.arrivalAlertEnabled === undefined || typeof value.arrivalAlertEnabled === 'boolean');
}

/** A point must be real coordinates taken within the last minute. */
export function validPoint(point: Position, now: number) {
  return Number.isFinite(point.latitude) &&
    Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.longitude) <= 180 &&
    Number.isFinite(point.timestamp) &&
    Math.abs(now - point.timestamp) <= 60_000;
}

/** The three server calls of a share. */
export interface ShareTransport {
  savedPins(group: string, credential: Credential): Promise<ShareChoices>;
  create(
    group: string,
    seconds: number,
    credential: Credential,
    key: string,
    arrivalAlert?: ArrivalAlertRequest,
  ): Promise<{ id: string; endsAt: string }>;
  point(share: StoredShare, point: Position, signal: AbortSignal): Promise<void>;
  stop(share: StoredShare): Promise<void>;
  pin(group: string, point: Position, credential: Credential): Promise<void>;
  revokeArrivalAlert(share: StoredShare): Promise<void>;
}

/** Build the HTTPS calls to the Location service. */
export function createShareTransport(
  endpoint: string,
  fetcher: typeof fetch = fetch,
  options: LocationGatewayOptions = {},
): ShareTransport {
  if (!locationGateway('gateway', endpoint, '1', options)) {
    throw new Error('Verified HTTPS Location gateway required');
  }

  /** Build the share URL, refusing anything that is not a UUID. */
  const path = (group: string, id?: string) => {
    if (!uuid.test(group) || (id !== undefined && !uuid.test(id))) throw new Error('Invalid share path');
    return `${endpoint}/groups/${group}/location/shares${id ? '/' + id : ''}`;
  };
  const locationPath = (group: string) => {
    if (!uuid.test(group)) throw new Error('Invalid share path');
    return `${endpoint}/groups/${group}/location`;
  };

  const checkCredential = (credential: Credential) => {
    if (credential.token.startsWith('local-') || credential.expiresAt <= Date.now()) {
      throw new Error('Current session required');
    }
  };

  /** One request with a 5 second limit. */
  async function request(
    url: string,
    method: string,
    token: string,
    body?: object,
    key?: string,
    signal?: AbortSignal,
  ) {
    const abort = new AbortController();

    /** Abort this request when the caller cancels or time runs out. */
    const cancel = () => abort.abort();

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(cancel, 5000);

    try {
      const response = await fetcher(url, {
        method,
        signal: abort.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-CircleUp-Client': 'mobile',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

      if (!response.ok) {
        // The status lets sharing tell a refusal (stop) from an outage (carry on).
        throw Object.assign(
          new Error(
            response.status === 401
              ? 'Session expired. Sign in again.'
              : 'Location sharing is unavailable. Collection stopped.',
          ),
          { status: response.status },
        );
      }

      return response.status === 204 ? undefined : await response.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return {
    /** Read active pin labels only; do not retain their coordinates in the UI. */
    async savedPins(group, credential) {
      checkCredential(credential);
      const value = await request(locationPath(group), 'GET', credential.token);

      if (!value || !Array.isArray(value.pins)) throw new Error('Saved pins are unavailable.');

      const now = Date.now();
      const pins = value.pins.flatMap((pin: unknown) => {
        if (!pin || typeof pin !== 'object') return [];
        const row = pin as Record<string, unknown>;
        const position =
          row.position && typeof row.position === 'object'
            ? (row.position as Record<string, unknown>)
            : undefined;
        const expiresAt = typeof row.expiresAt === 'string' ? row.expiresAt : '';
        const expiration = Date.parse(expiresAt);

        if (
          typeof row.id !== 'string' ||
          !uuid.test(row.id) ||
          !Number.isFinite(expiration) ||
          expiration <= now
        ) {
          return [];
        }

        const label =
          typeof position?.label === 'string' && position.label.trim()
            ? position.label.trim().slice(0, 80)
            : 'Saved pin';

        return [{ id: row.id, label, expiresAt }];
      });

      return { school: value.school === true, pins };
    },

    /** Create a share on the server. */
    async create(group, seconds, credential, key, arrivalAlert) {
      checkCredential(credential);

      const value = await request(
        path(group),
        'POST',
        credential.token,
        { durationSeconds: seconds, ...(arrivalAlert ? { arrivalAlert } : {}) },
        key,
      );

      if (!value || !uuid.test(value.id) || !Number.isFinite(Date.parse(value.endsAt))) {
        throw new Error('Invalid share response');
      }

      return { id: value.id, endsAt: value.endsAt };
    },

    /** Send the latest position. */
    async point(share, point, signal) {
      if (share.gateway !== endpoint) {
        throw Object.assign(new Error('Location gateway changed. Stop sharing.'), { status: 409 });
      }

      await request(
        path(share.group, share.id) + '/point',
        'PUT',
        share.token,
        {
          latitude: point.latitude,
          longitude: point.longitude,
          capturedAt: new Date(point.timestamp).toISOString(),
          sequence: share.sequence,
          ...(share.arrivalAlertEnabled &&
          typeof point.accuracyMeters === 'number' &&
          Number.isFinite(point.accuracyMeters) &&
          point.accuracyMeters >= 0
            ? { accuracyMeters: point.accuracyMeters }
            : {}),
        },
        undefined,
        signal,
      );
    },

    /** End the share on the server. */
    async stop(share) {
      if (share.gateway !== endpoint) throw new Error('Location gateway changed. Stop sharing.');
      await request(path(share.group, share.id), 'DELETE', share.token);
    },

    /** Drop one pin where the member is now. */
    async pin(group, point, credential) {
      checkCredential(credential);

      await request(
        locationPath(group) + '/pins',
        'POST',
        credential.token,
        { latitude: point.latitude, longitude: point.longitude, label: 'Shared position pin' },
        `pin-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
    },

    /** Withdraw only the optional alert while leaving the timed share active. */
    async revokeArrivalAlert(share) {
      if (share.gateway !== endpoint) throw new Error('Location gateway changed. Stop sharing.');
      await request(path(share.group, share.id) + '/arrival-alert', 'DELETE', share.token);
    },
  };
}
