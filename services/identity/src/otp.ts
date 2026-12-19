// Standalone email OTP lifecycle for local development; no HTTP, mailbox or database access.
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

export interface OtpSettings {
  readonly lifetimeMs: number;
  readonly maxAttempts: number;
  readonly resendCooldownMs: number;
}

export const DEVELOPMENT_OTP_SETTINGS: OtpSettings = Object.freeze({
  lifetimeMs: 5 * 60_000,
  maxAttempts: 5,
  resendCooldownMs: 60_000,
});

interface Challenge {
  id: string;
  digest: Buffer;
  expiresAt: number;
  resendAt: number;
  failedAttempts: number;
  consumed: boolean;
}

interface OtpOptions {
  settings?: OtpSettings;
  now?: () => number;
  generateCode?: () => string;
}

export type OtpIssueResult =
  | { issued: true; code: string; expiresAt: number }
  | { issued: false; reason: 'RESEND_COOLDOWN'; retryAfterMs: number };

export type OtpVerifyResult =
  | { verified: true }
  | { verified: false; reason: 'INVALID_CODE' | 'EXPIRED' | 'CONSUMED' | 'ATTEMPTS_EXHAUSTED' };

/** One process owns these records and this secret; restart loses all challenges. */
export class InMemoryEmailOtp {
  private readonly challenges = new Map<string, Challenge>();
  private readonly secret = randomBytes(32);
  private readonly settings: OtpSettings;
  private readonly now: () => number;
  private readonly generateCode: () => string;

  /** Validate OTP limits and choose the real clock/generator, or the test replacements supplied by the caller. */
  constructor(options: OtpOptions = {}) {
    this.settings = { ...(options.settings ?? DEVELOPMENT_OTP_SETTINGS) };
    const { lifetimeMs, maxAttempts, resendCooldownMs } = this.settings;
    if (![lifetimeMs, maxAttempts, resendCooldownMs].every(Number.isSafeInteger) ||
        lifetimeMs <= 0 || maxAttempts <= 0 || resendCooldownMs < 0) {
      throw new Error('OTP settings require positive integer lifetime/attempts and non-negative integer cooldown');
    }
    this.now = options.now ?? Date.now;
    // randomInt uses Node's cryptographic generator. padStart preserves leading zeroes.
    this.generateCode = options.generateCode ?? (() => randomInt(0, 1_000_000).toString().padStart(6, '0'));
  }

  /** Normalize only surrounding whitespace; email local-part case rules need a shared account contract. */
  private emailKey(email: string): string {
    if (typeof email !== 'string' || !email.trim() || email.trim().length > 254) {
      throw new Error('A non-empty email of at most 254 characters is required');
    }
    return email.trim();
  }

  /** Read the clock in milliseconds and reject values that cannot safely support expiry calculations. */
  private timestamp(): number {
    const value = this.now();
    if (!Number.isSafeInteger(value) || value < 0 ||
        !Number.isSafeInteger(value + Math.max(this.settings.lifetimeMs, this.settings.resendCooldownMs))) {
      throw new Error('OTP clock must return a safe non-negative epoch-millisecond timestamp');
    }
    return value;
  }

  /** Bind the keyed hash to the recipient and challenge; plain code is never kept in the record. */
  private digest(email: string, id: string, code: string): Buffer {
    return createHmac('sha256', this.secret).update(JSON.stringify([email, id, code])).digest();
  }

  /** Create or replace an email's code after cooldown; return its digits only to the internal delivery caller. */
  issue(email: string): OtpIssueResult {
    const key = this.emailKey(email);
    const now = this.timestamp();
    const previous = this.challenges.get(key);
    if (previous && now < previous.resendAt) {
      return { issued: false, reason: 'RESEND_COOLDOWN', retryAfterMs: previous.resendAt - now };
    }

    // Avoid resending the exact previous digits. Bound retries so a broken test generator cannot hang.
    let code: string | undefined;
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = this.generateCode();
      if (typeof candidate !== 'string' || !/^\d{6}$/.test(candidate)) {
        throw new Error('OTP generator must return exactly six digits');
      }
      if (!previous || !timingSafeEqual(previous.digest, this.digest(key, previous.id, candidate))) {
        code = candidate;
        break;
      }
    }
    if (code === undefined) throw new Error('OTP generator repeatedly returned the previous code');

    // Replacing this email's record invalidates its old code and starts a fresh attempt budget.
    const id = randomUUID();
    const expiresAt = now + this.settings.lifetimeMs;
    this.challenges.set(key, {
      id, digest: this.digest(key, id, code), expiresAt,
      resendAt: now + this.settings.resendCooldownMs, failedAttempts: 0, consumed: false,
    });
    // Sensitive internal delivery result: never send this object to an HTTP client or logger.
    return { issued: true, code, expiresAt };
  }

  /** Check the current code's state and digits, count mistakes, and allow a matching code to succeed once. */
  verify(email: string, code: string): OtpVerifyResult {
    const key = this.emailKey(email);
    const now = this.timestamp();
    const challenge = this.challenges.get(key);
    // Check lifecycle state before comparing digits: a correct code must still be unused and unexpired.
    if (!challenge) return { verified: false, reason: 'INVALID_CODE' };
    if (challenge.consumed) return { verified: false, reason: 'CONSUMED' };
    if (now >= challenge.expiresAt) return { verified: false, reason: 'EXPIRED' };
    if (challenge.failedAttempts >= this.settings.maxAttempts) {
      return { verified: false, reason: 'ATTEMPTS_EXHAUSTED' };
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) ||
        !timingSafeEqual(challenge.digest, this.digest(key, challenge.id, code))) {
      challenge.failedAttempts++;
      return { verified: false, reason: challenge.failedAttempts >= this.settings.maxAttempts
        ? 'ATTEMPTS_EXHAUSTED' : 'INVALID_CODE' };
    }
    // No await between checking and consuming: a second call in this instance cannot reuse success.
    challenge.consumed = true;
    return { verified: true };
  }
}
