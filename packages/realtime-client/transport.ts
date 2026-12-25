import { RealtimeClient, type ClientOptions, type SocketTransport } from './client.js';

/** Client options plus the API address and how to get the session token. */
export interface PlatformOptions extends Omit<ClientOptions, 'ticket' | 'socket'> {
  apiOrigin: string;
  token(signal: AbortSignal): Promise<string>;
  fetch?: typeof globalThis.fetch;
  socket?: (url: string) => SocketTransport;
}

/** Preserve only safe HTTP status so auth failures stop reconnect loops without leaking bodies. */
export class TransportError extends Error {
  /** Carry status for retry/denial decisions while excluding sensitive HTTP response bodies. */
  constructor(readonly status: number) {
    super('Realtime request failed');
  }
}

/** Keep token refresh outside this helper; platform differences are explicit in request context. */
export function platformClient(
  options: PlatformOptions,
  context: 'web' | 'mobile'
): RealtimeClient {
  const origin = new URL(options.apiOrigin);

  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/'
  ) {
    throw new Error('API origin must contain only scheme and host');
  }

  if (
    origin.protocol === 'http:' &&
    !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
  ) {
    throw new Error('Plaintext ticket requests are restricted to loopback development');
  }

  return new RealtimeClient({
    ...options,
    socket:
      options.socket ??
      (url => new globalThis.WebSocket(url) as unknown as SocketTransport),
    ticket: async signal => {
      const token = await options.token(signal);

      const response = await (options.fetch ?? globalThis.fetch)(
        origin.origin + '/v1/realtime/tickets',
        {
          method: 'POST',
          signal,
          credentials: 'omit',
          headers: { Authorization: `Bearer ${token}`, 'X-CircleUp-Client': context },
        }
      );

      if (!response.ok) throw new TransportError(response.status);
      const body = await response.json();

      if (typeof body.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.ticket)) {
        throw new Error('Invalid ticket response');
      }

      return body.ticket;
    },
  });
}
