import { invitationHost } from './invite-host.js';
export { invitationHost } from './invite-host.js';

/** Preserve custom-scheme invitations; HTTPS trusts only the configured exact host/path. */
export function invitationFromUrl(
  raw: string,
  configuredHost = process.env.EXPO_PUBLIC_CIRCLEUP_INVITE_HOST,
): string | undefined {
  if (raw.length > 2048) return undefined;
  try {
    const url = new URL(raw);
    if (url.search || url.username || url.password || url.port) return undefined;
    if (url.protocol === 'https:') {
      const host = invitationHost(configuredHost);
      // Inspect the original path too: URL normalization must not admit /other/../join.
      const match = /^https:\/\/([^/?#]+)(\/[^?#]*)#([^?#]+)$/.exec(raw);
      if (!host || !match || match[1].toLowerCase() !== host || match[2] !== '/join' ||
          url.hostname !== host || /[\u0000-\u0020\u007f]/.test(raw)) return undefined;
      return /^(?:g_)?[a-f0-9]{64}$/.test(match[3]) ? match[3] : undefined;
    }
    if (url.protocol !== 'circleup:' || url.hostname !== 'join' ||
      (url.pathname !== '' && url.pathname !== '/')) {
      return undefined;
    }
    const token = url.hash.slice(1);
    return /^[A-Za-z0-9_-]{20,512}$/.test(token) ? token : undefined;
  } catch { return undefined; }
}

/** A `g_` fragment marks a shared circle link; the API token does not include that mark. */
export function circleJoinToken(token: string): string | undefined {
  if (!token.startsWith('g_')) return undefined;

  const value = token.slice(2);
  return /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}
