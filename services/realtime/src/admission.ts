import { RealtimeError } from './auth.js';

/** Bound local admission memory and work; deployment-wide limits belong at the gateway too. */
export class Admission {
  private readonly entries = new Map<string, { count: number; until: number }>();

  /** Expired entries are discarded; saturation rejects new keys instead of evicting live limits. */
  take(key: string, limit: number): void {
    const now = Date.now();

    for (const [id, value] of this.entries)
      if (value.until <= now) this.entries.delete(id);

    let value = this.entries.get(key);

    if (!value) {
      if (this.entries.size >= 4096) throw new RealtimeError(429, 'RATE_LIMITED');
      value = { count: 0, until: now + 60_000 };
      this.entries.set(key, value);
    }

    if (++value.count > limit) throw new RealtimeError(429, 'RATE_LIMITED');
  }
}
