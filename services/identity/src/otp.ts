// Local storage adapter. OTP rules are shared with durable registration through OtpRules.
import { randomBytes } from 'node:crypto';
import {
  OtpRules,
  type OtpChallenge,
  type OtpIssueResult,
  type OtpOptions,
  type OtpVerifyResult,
} from './otp-rules.js';

// Preserve the original learning/test import path while contracts live beside the shared rules.
export { DEVELOPMENT_OTP_SETTINGS } from './otp-rules.js';
export type { OtpSettings, OtpIssueResult, OtpVerifyResult } from './otp-rules.js';

/** Code storage kept in memory, for the local demo and tests. */
export class InMemoryEmailOtp {
  private readonly challenges = new Map<string, OtpChallenge>();
  private readonly rules: OtpRules;

  /** Give this local instance its own secret and optional deterministic test dependencies. */
  constructor(options: OtpOptions = {}) {
    this.rules = new OtpRules(randomBytes(32), options);
  }

  /** Preserve the original local-demo email behavior; durable account normalization belongs to its service. */
  private emailKey(email: string): string {
    if (typeof email !== 'string' || !email.trim() || email.trim().length > 254) {
      throw new Error('A non-empty email of at most 254 characters is required');
    }

    return email.trim();
  }

  /** Apply shared issuance rules and save the prepared challenge in this instance's Map. */
  issue(email: string): OtpIssueResult {
    const key = this.emailKey(email);
    const issued = this.rules.issue(key, this.challenges.get(key));
    if (!issued.issued) return issued;
    this.challenges.set(key, issued.challenge);

    return { issued: true, deliveryId: issued.challenge.id, code: issued.code, expiresAt: issued.expiresAt };
  }

  /** Shared rules update the Map's challenge directly; no asynchronous work separates checking/consumption. */
  verify(email: string, code: string): OtpVerifyResult {
    const key = this.emailKey(email);

    return this.rules.verify(key, code, this.challenges.get(key));
  }
}
