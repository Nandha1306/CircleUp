// Shared OTP behavior. Storage adapters decide when to save the challenge changes made here.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

/** Code lifetime, allowed tries and resend wait. */
export interface OtpSettings {
  readonly lifetimeMs: number;
  readonly maxAttempts: number;
  readonly resendCooldownMs: number;
}

// 5 minutes to use a code, 5 tries, 60 seconds between sends.
export const DEVELOPMENT_OTP_SETTINGS: OtpSettings = Object.freeze({
  lifetimeMs: 5 * 60_000,
  maxAttempts: 5,
  resendCooldownMs: 60_000,
});

/** What is stored for one issued code: a digest, never the code itself. */
export interface OtpChallenge {
  id: string;
  digest: Buffer;
  expiresAt: number;
  resendAt: number;
  failedAttempts: number;
  consumed: boolean;
}

/** Overrides used mainly by tests. */
export interface OtpOptions {
  settings?: OtpSettings;
  now?: () => number;
  generateCode?: () => string;
}

/** A new code, or how long to wait. */
export type OtpIssueResult =
  | { issued: true; deliveryId: string; code: string; expiresAt: number }
  | { issued: false; reason: 'RESEND_COOLDOWN'; retryAfterMs: number };

/** Success, or why the code was refused. */
export type OtpVerifyResult =
  | { verified: true }
  | { verified: false; reason: 'INVALID_CODE' | 'EXPIRED' | 'CONSUMED' | 'ATTEMPTS_EXHAUSTED' };

/** Anything that can issue a code for an email. */
export interface OtpIssuer {
  issue(email: string): OtpIssueResult | Promise<OtpIssueResult>;
}

/** An issued code plus the record to save. */
type PreparedIssue =
  | { issued: true; code: string; expiresAt: number; challenge: OtpChallenge }
  | Extract<OtpIssueResult, { issued: false }>;

/** Issue and check one-time codes without any storage. */
export class OtpRules {
  private readonly secret: Buffer;
  private readonly settings: OtpSettings;
  private readonly now: () => number;
  private readonly generateCode: () => string;

  /** Copy validated configuration and the secret; tests can inject a clock and deterministic digits. */
  constructor(secret: Buffer, options: OtpOptions = {}) {
    if (secret.length < 32) throw new Error('OTP hashing secret must contain at least 32 bytes');
    this.secret = Buffer.from(secret);
    this.settings = { ...(options.settings ?? DEVELOPMENT_OTP_SETTINGS) };
    const { lifetimeMs, maxAttempts, resendCooldownMs } = this.settings;

    if (
      ![lifetimeMs, maxAttempts, resendCooldownMs].every(Number.isSafeInteger) ||
      lifetimeMs <= 0 ||
      maxAttempts <= 0 ||
      resendCooldownMs < 0
    ) {
      throw new Error(
        'OTP settings require positive integer lifetime/attempts and non-negative integer cooldown',
      );
    }

    this.now = options.now ?? Date.now;

    this.generateCode =
      options.generateCode ?? (() => randomInt(0, 1_000_000).toString().padStart(6, '0'));
  }

  /** Read trusted epoch milliseconds and reject values unsafe for expiry arithmetic. */
  timestamp(): number {
    const now = this.now();

    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      !Number.isSafeInteger(
        now + Math.max(this.settings.lifetimeMs, this.settings.resendCooldownMs),
      )
    ) {
      throw new Error('OTP clock must return a safe non-negative epoch-millisecond timestamp');
    }

    return now;
  }

  /** Bind protected digits to their email/challenge using Node's established HMAC implementation. */
  private digest(email: string, id: string, code: string): Buffer {
    return createHmac('sha256', this.secret)
      .update(JSON.stringify([email, id, code]))
      .digest();
  }

  /** Prepare a replacement challenge after cooldown; callers must save it before delivering the code. */
  issue(email: string, previous?: OtpChallenge): PreparedIssue {
    const now = this.timestamp();

    if (previous && now < previous.resendAt) {
      return { issued: false, reason: 'RESEND_COOLDOWN', retryAfterMs: previous.resendAt - now };
    }

    let code: string | undefined;

    // Avoid identical replacements and bound retries when an injected generator is broken.
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = this.generateCode();

      if (typeof candidate !== 'string' || !/^\d{6}$/.test(candidate)) {
        throw new Error('OTP generator must return exactly six digits');
      }

      if (
        !previous ||
        !timingSafeEqual(previous.digest, this.digest(email, previous.id, candidate))
      ) {
        code = candidate;
        break;
      }
    }

    if (code === undefined) throw new Error('OTP generator repeatedly returned the previous code');
    const id = randomUUID();
    const expiresAt = now + this.settings.lifetimeMs;

    return {
      issued: true,
      code,
      expiresAt,
      challenge: {
        id,
        digest: this.digest(email, id, code),
        expiresAt,
        resendAt: now + this.settings.resendCooldownMs,
        failedAttempts: 0,
        consumed: false,
      },
    };
  }

  /** A delivery check must never consume a code or increment the verification counter. */
  canDeliver(challenge: OtpChallenge | undefined, deliveryId: string): boolean {
    return !!challenge && challenge.id === deliveryId && !challenge.consumed &&
      challenge.failedAttempts < this.settings.maxAttempts && this.timestamp() < challenge.expiresAt;
  }

  /** Apply lifecycle checks, then change only this challenge's attempts or consumed state. No I/O occurs here. */
  verify(email: string, code: string, challenge?: OtpChallenge): OtpVerifyResult {
    const now = this.timestamp();

    if (!challenge) return { verified: false, reason: 'INVALID_CODE' };
    if (challenge.consumed) return { verified: false, reason: 'CONSUMED' };
    if (now >= challenge.expiresAt) return { verified: false, reason: 'EXPIRED' };

    if (challenge.failedAttempts >= this.settings.maxAttempts) {
      return { verified: false, reason: 'ATTEMPTS_EXHAUSTED' };
    }

    if (
      typeof code !== 'string' ||
      !/^\d{6}$/.test(code) ||

      // timingSafeEqual takes the same time however many digits match.
      !timingSafeEqual(challenge.digest, this.digest(email, challenge.id, code))
    ) {
      challenge.failedAttempts++;

      return {
        verified: false,
        reason:
          challenge.failedAttempts >= this.settings.maxAttempts
            ? 'ATTEMPTS_EXHAUSTED'
            : 'INVALID_CODE',
      };
    }

    challenge.consumed = true;

    return { verified: true };
  }
}
