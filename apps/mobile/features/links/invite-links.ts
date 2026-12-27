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
