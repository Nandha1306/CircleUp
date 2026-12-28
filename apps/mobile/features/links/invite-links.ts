/** Reject unexpected hosts, paths, credentials, queries and oversized tokens. */
export function invitationFromUrl(raw: string): string | undefined {
  if (raw.length > 2048) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'circleup:' || url.hostname !== 'join' ||
      (url.pathname !== '' && url.pathname !== '/') || url.search || url.username || url.password || url.port) {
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
