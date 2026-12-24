import { platformClient, type PlatformOptions } from './transport.js';

/** React Native uses mobile bearer context; physical-device URLs/lifecycle come from its host app. */
export function createNativeClient(options: PlatformOptions) {
  return platformClient(options, 'mobile');
}
