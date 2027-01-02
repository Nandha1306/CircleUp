/** A tap is only a hint to reload authorized calls, never an authorization grant. */
export function isFreshCallNotification(value: unknown, now = Date.now()): boolean {
  if (!value || typeof value !== 'object') return false;
  const data = value as { kind?: unknown; expiresAt?: unknown };
  if (data.kind !== 'call' || typeof data.expiresAt !== 'string' || !/^\d{13}$/.test(data.expiresAt)) return false;
  const expiresAt = Number(data.expiresAt);
  return expiresAt > now && expiresAt <= now + 60_000;
}
