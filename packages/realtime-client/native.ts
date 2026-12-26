import { platformClient, type PlatformOptions } from './transport.js';
import type { SocketTransport } from './client.js';

/** React Native uses mobile bearer context; physical-device URLs/lifecycle come from its host app. */
export function createNativeClient(options: PlatformOptions) {
  return platformClient({
    ...options,
    socket: options.socket ?? (url => {
      // An explicit empty Origin suppresses Android's default browser Origin.
      // The mobile connection still authenticates with its single-use ticket.
      const NativeSocket = globalThis.WebSocket as unknown as new (
        url: string, protocols: undefined, options: { headers: { origin: string } },
      ) => SocketTransport;
      return new NativeSocket(url, undefined, { headers: { origin: '' } });
    }),
  }, 'mobile');
}
