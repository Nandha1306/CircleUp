import { platformClient, type PlatformOptions } from './transport.js';

/** Browser supplies Origin itself; fetch omits cookies and uses the application's in-memory token. */
export function createWebClient(options: PlatformOptions) {
  return platformClient(options, 'web');
}
