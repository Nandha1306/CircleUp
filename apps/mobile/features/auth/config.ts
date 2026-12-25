/** The app's public settings. */
export interface MobileConfig {
  baseUrl: string;
  mode: 'mock' | 'gateway';
  consentVersion: string;
}

// Expo replaces EXPO_PUBLIC_* values in the client bundle. They are public
// configuration, never a place for secrets, test tokens or an API credential.
/** Read and check the API address and mode; release builds must use HTTPS. */
export function mobileConfig(
  development: boolean,
  baseUrl?: string,
  requestedMode?: string,
  consentVersion = 'v1',
): MobileConfig {
  const mode = requestedMode ?? (development ? 'mock' : 'gateway');

  if (!['mock', 'gateway'].includes(mode) || (!development && mode !== 'gateway')) {
    throw new Error('Choose a valid API mode. Mock mode is development-only.');
  }

  if (!development && !baseUrl) throw new Error('Configure the HTTPS API address before building the app.');
  let url: URL;

  try {
    url = new URL(baseUrl ?? 'http://127.0.0.1:17880/v1');
  } catch {
    throw new Error('Configure a valid API address ending in /v1.');
  }

  const local = ['127.0.0.1', 'localhost', '10.0.2.2', '[::1]'].includes(url.hostname);

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.replace(/\/$/, '') !== '/v1' ||
    (url.protocol !== 'https:' && !(development && mode === 'mock' && local && url.protocol === 'http:')) ||
    !consentVersion.trim() ||
    consentVersion.length > 40
  ) {
    throw new Error(
      'Use an HTTPS API address ending in /v1. Local HTTP is available only for development mocks.',
    );
  }

  return { baseUrl: url.toString().replace(/\/$/, ''), mode: mode as MobileConfig['mode'], consentVersion };
}
