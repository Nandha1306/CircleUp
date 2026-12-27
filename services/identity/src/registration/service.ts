// Application flow: coordinate shared OTP/age rules with a transaction-capable repository, without SQL.
import { randomUUID } from 'node:crypto';
import { OtpRules, type OtpIssueResult, type OtpOptions } from '../otp-rules.js';
import { checkRegistrationAge } from '../registration-age-policy.js';
import { emailKey } from './email.js';
import { IdentityError } from './errors.js';
import type {
  RegistrationOperations,
  RegistrationProfile,
  RegistrationRepository,
  SessionFactory,
  SessionResponse,
} from './types.js';

/** Email sign-in: send a code, check it, and create the account if new. */
export class RegistrationService implements RegistrationOperations {
  private readonly otp: OtpRules;

  /** Receive storage through its interface and configure shared OTP rules with the service secret. */
  constructor(
    private readonly repository: RegistrationRepository,
    secret: Buffer,
    options: OtpOptions = {},
  ) {
    this.otp = new OtpRules(secret, options);
  }

  /** Delegate dependency readiness to storage rather than mixing it into business rules. */
  async ready(): Promise<void> {
    await this.repository.ready();
  }

  /** Prepare through shared rules and persist inside the lock before returning delivery digits. */
  async issue(email: string): Promise<OtpIssueResult> {
    const key = emailKey(email);

    return this.repository.transaction(key, async (transaction) => {
      const issued = this.otp.issue(key, await transaction.findChallenge(key));
      if (!issued.issued) return issued;
      await transaction.saveChallenge(key, issued.challenge);

      return {
        issued: true,
        deliveryId: issued.challenge.id,
        code: issued.code,
        expiresAt: issued.expiresAt,
      };
    });
  }

  /** Re-read the current challenge under the issuance lock, then release it before network I/O. */
  async canDeliver(email: string, deliveryId: string): Promise<boolean> {
    const key = emailKey(email);
    return this.repository.transaction(key, async transaction =>
      this.otp.canDeliver(await transaction.findChallenge(key), deliveryId),
    );
  }

  /** Check a new account's profile before any account is inserted. */
  private requireProfile(profile?: RegistrationProfile): RegistrationProfile {
    if (
      !profile ||
      !profile.displayName.trim() ||
      profile.displayName.length > 80 ||
      !/^[A-Z]{2}$/.test(profile.region) ||
      !profile.consentVersion.trim() ||
      profile.consentVersion.length > 40
    ) {
      throw new IdentityError(
        400,
        'PROFILE_REQUIRED',
        'A valid profile is required for registration',
      );
    }

    return profile;
  }

  /** Keep verification, signup and consumption atomic while preserving failed-attempt commits. */
  async verify(
    email: string,
    code: string,
    profile: RegistrationProfile | undefined,
    session: SessionFactory,
  ): Promise<SessionResponse> {
    const key = emailKey(email);

    const response = await this.repository.transaction(key, async (transaction) => {
      const now = new Date(this.otp.timestamp());
      if (!Number.isFinite(now.getTime())) throw new Error('Invalid Identity clock');
      const challenge = await transaction.findChallenge(key);
      const failuresBefore = challenge?.failedAttempts;
      const decision = this.otp.verify(key, code, challenge);

      // A wrong code is counted and saved.
      if (!decision.verified) {
        if (challenge && challenge.failedAttempts !== failuresBefore) {
          await transaction.saveAttempts(key, challenge.failedAttempts);
        }

        // Returning commits wrong attempts; throwing here would undo them.
        return undefined;
      }

      let account = await transaction.findAccount(key);

      if (!account) {
        const validProfile = this.requireProfile(profile);
        const policy = await transaction.readPolicy(validProfile.region);

        const age = checkRegistrationAge(validProfile.dateOfBirth, now.toISOString().slice(0, 10), {
          registrationAgeMin: policy.ageMin,
          registrationAgeMax: policy.ageMax,
        });

        if (!age.eligible) {
          throw new IdentityError(
            age.reason === 'INVALID_DATE_OF_BIRTH' ? 400 : 403,
            age.reason,
            'Registration date of birth does not satisfy the policy',
          );
        }

        account = {
          id: randomUUID(),
          email: key,
        };

        await transaction.insertAccount(account, validProfile, now, policy.version);
      }

      // Session writes share this transaction; a signing/storage failure also rolls back signup.
      const result = await session({ ...account, emailVerified: true }, transaction);

      if (
        !result.accessToken ||
        result.tokenType !== 'Bearer' ||
        !Number.isSafeInteger(result.expiresIn) ||
        result.expiresIn < 0
      ) {
        throw new Error('Invalid session response');
      }

      await transaction.consumeChallenge(key);

      return result;
    });

    if (!response) throw new IdentityError(401, 'INVALID_OTP', 'Code is invalid or unavailable');

    return response;
  }

  /** Verify and consume an emailed code without creating an account or session. */
  async confirmCode(email: string, code: string): Promise<void> {
    const key = emailKey(email);

    const verified = await this.repository.transaction(key, async (transaction) => {
      const challenge = await transaction.findChallenge(key);
      const failuresBefore = challenge?.failedAttempts;
      const decision = this.otp.verify(key, code, challenge);

      if (!decision.verified) {
        if (challenge && challenge.failedAttempts !== failuresBefore) {
          await transaction.saveAttempts(key, challenge.failedAttempts);
        }

        // Returning commits wrong attempts; throwing here would undo them.
        return false;
      }

      await transaction.consumeChallenge(key);

      return true;
    });

    if (!verified) throw new IdentityError(401, 'INVALID_OTP', 'Code is invalid or unavailable');
  }
}
