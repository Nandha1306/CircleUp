// Durable NA-A01 logic. Each email's transaction serializes issuance, attempts and account creation.
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { checkRegistrationAge } from '../registration-age-policy.js';
import { DEVELOPMENT_OTP_SETTINGS, type OtpIssueResult } from '../otp.js';

export interface RegistrationProfile {
  displayName: string;
  dateOfBirth: string;
  region: string;
  consentVersion: string;
}

/** Share only verified contact data with the later session provider, never DOB. */
export interface VerifiedAccount {
  id: string;
  email: string;
  emailVerified: true;
}

export interface SessionResponse {
  accessToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

export class IdentityError extends Error {
  /** Attach a safe HTTP status/code to an expected failure that routes may explain to the client. */
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

interface ChallengeRow {
  id: string;
  digest: Buffer;
  expires_at: Date;
  resend_at: Date;
  failed_attempts: number;
  consumed: boolean;
}

interface StoreOptions {
  now?: () => number;
  generateCode?: () => string;
}

export class PostgresRegistrationStore {
  private readonly secret: Buffer;
  private readonly now: () => number;
  private readonly generateCode: () => string;

  /** Reuse the supplied database pool and secret; allow deterministic time/code generation in tests. */
  constructor(readonly pool: Pool, secret: Buffer, options: StoreOptions = {}) {
    if (secret.length < 32) throw new Error('OTP hashing secret must contain at least 32 bytes');
    this.secret = Buffer.from(secret);
    this.now = options.now ?? Date.now;
    this.generateCode = options.generateCode ?? (() => randomInt(0, 1_000_000).toString().padStart(6, '0'));
  }

  /** Validate an email key, trim whitespace and normalize only its domain for consistent database lookup. */
  private emailKey(email: string): string {
    const trimmed = email.trim();
    if (!trimmed || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      throw new IdentityError(400, 'INVALID_EMAIL', 'Provide a valid email');
    }
    // Preserve local-part case; lowercase only the DNS domain. Consumers must use the same rule.
    const at = trimmed.lastIndexOf('@');
    return trimmed.slice(0, at) + trimmed.slice(at).toLowerCase();
  }

  /** Read a trusted server instant and ensure its value and OTP expiry fit JavaScript's Date range. */
  private instant(): Date {
    const value = this.now();
    if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000 - DEVELOPMENT_OTP_SETTINGS.lifetimeMs) {
      throw new Error('Invalid Identity clock');
    }
    return new Date(value);
  }

  /** Produce the protected value stored for these digits, bound to this email and challenge ID. */
  private digest(email: string, id: string, code: string): Buffer {
    return createHmac('sha256', this.secret).update(JSON.stringify([email, id, code])).digest();
  }

  /** Run one email's operations on one locked connection; commit success or roll back errors, then release it. */
  private async transaction<T>(email: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Also locks absent rows, so first-time requests and registration cannot race across replicas.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity:email:${email}`]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  /** Confirm the required tables and global policy exist; a connection alone is not enough for readiness. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT email FROM identity.email_challenges LIMIT 0');
    await this.pool.query('SELECT id FROM identity.accounts LIMIT 0');
    const result = await this.pool.query("SELECT version FROM identity.registration_policy WHERE scope = 'global'");
    if (result.rowCount !== 1) throw new Error('Identity registration policy missing');
  }

  /** Persist a fresh protected code after cooldown, returning delivery digits only after the transaction commits. */
  async issue(email: string): Promise<OtpIssueResult> {
    const key = this.emailKey(email);
    // Keeping the read and replacement under the same lock prevents two replicas issuing at once.
    return this.transaction(key, async (client) => {
      const now = this.instant().getTime();
      const previous = (await client.query<ChallengeRow>('SELECT * FROM identity.email_challenges WHERE email = $1', [key])).rows[0];
      if (previous && now < previous.resend_at.getTime()) {
        return { issued: false, reason: 'RESEND_COOLDOWN', retryAfterMs: previous.resend_at.getTime() - now };
      }
      // Regenerate repeated digits, but stop a broken injected generator from looping forever.
      let code: string | undefined;
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = this.generateCode();
        if (!/^\d{6}$/.test(candidate)) throw new Error('OTP generator must return six digits');
        if (!previous || !timingSafeEqual(previous.digest, this.digest(key, previous.id, candidate))) {
          code = candidate;
          break;
        }
      }
      if (!code) throw new Error('OTP generator repeatedly returned previous code');
      const id = randomUUID();
      const expiresAt = now + DEVELOPMENT_OTP_SETTINGS.lifetimeMs;
      // UPSERT replaces the current challenge while resetting consumption and failed attempts.
      await client.query(`INSERT INTO identity.email_challenges(email,id,digest,expires_at,resend_at)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT(email) DO UPDATE SET id=EXCLUDED.id,
        digest=EXCLUDED.digest,expires_at=EXCLUDED.expires_at,resend_at=EXCLUDED.resend_at,
        failed_attempts=0,consumed=false`, [key, id, this.digest(key, id, code),
        new Date(expiresAt), new Date(now + DEVELOPMENT_OTP_SETTINGS.resendCooldownMs)]);
      return { issued: true, code, expiresAt };
    });
  }

  /** Verify once, create an age-eligible new account if needed, and consume the code in one transaction. */
  async verify(
    email: string, code: string, profile: RegistrationProfile | undefined,
    session: (account: VerifiedAccount) => SessionResponse,
  ): Promise<SessionResponse> {
    const key = this.emailKey(email);
    const result = await this.transaction(key, async (client) => {
      const now = this.instant();
      const challenge = (await client.query<ChallengeRow>('SELECT * FROM identity.email_challenges WHERE email=$1', [key])).rows[0];
      if (!challenge || challenge.consumed || now >= challenge.expires_at ||
          challenge.failed_attempts >= DEVELOPMENT_OTP_SETTINGS.maxAttempts) return undefined;
      if (!/^\d{6}$/.test(code) || !timingSafeEqual(challenge.digest, this.digest(key, challenge.id, code))) {
        // Return instead of throwing here: COMMIT must preserve the failed-attempt increment.
        await client.query('UPDATE identity.email_challenges SET failed_attempts=failed_attempts+1 WHERE email=$1', [key]);
        return undefined;
      }
      // Existing accounts keep their stored profile; only new accounts need registration-age validation.
      let account = (await client.query<{ id: string; email: string }>('SELECT id,email FROM identity.accounts WHERE email=$1', [key])).rows[0];
      if (!account) {
        if (!profile || !profile.displayName.trim() || profile.displayName.length > 80 ||
            !/^[A-Z]{2}$/.test(profile.region) || !profile.consentVersion.trim() || profile.consentVersion.length > 40) {
          throw new IdentityError(400, 'PROFILE_REQUIRED', 'A valid profile is required for registration');
        }
        // Lock the chosen policy through account creation; admin writers must use row updates.
        const policy = (await client.query<{ age_min: number; age_max: number; version: number }>(
          "SELECT age_min,age_max,version FROM identity.registration_policy WHERE scope='global' FOR SHARE")).rows[0];
        if (!policy) throw new Error('Registration policy missing');
        // Take today's date from the trusted UTC instant, not the device's clock or timezone.
        const decision = checkRegistrationAge(profile.dateOfBirth, now.toISOString().slice(0, 10), {
          registrationAgeMin: policy.age_min, registrationAgeMax: policy.age_max,
        });
        if (!decision.eligible) throw new IdentityError(decision.reason === 'INVALID_DATE_OF_BIRTH' ? 400 : 403,
          decision.reason, 'Registration date of birth does not satisfy the policy');
        account = { id: randomUUID(), email: key };
        await client.query(`INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,
          region,consent_version,registration_policy_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [account.id, key, now, profile.displayName.trim(), profile.dateOfBirth, profile.region,
          profile.consentVersion, policy.version]);
      }
      // This synchronous response factory must have no external side effects. NA-A02 must integrate
      // durable session creation into this same transaction rather than creating orphan sessions.
      const response = session({ ...account, emailVerified: true });
      if (!response.accessToken || response.tokenType !== 'Bearer' || !Number.isSafeInteger(response.expiresIn) || response.expiresIn < 0) {
        throw new Error('Invalid session response');
      }
      await client.query('UPDATE identity.email_challenges SET consumed=true WHERE email=$1', [key]);
      return response;
    });
    // Throw after COMMIT so an incorrect-code attempt remains counted in the database.
    if (!result) throw new IdentityError(401, 'INVALID_OTP', 'Code is invalid or unavailable');
    return result;
  }
}
