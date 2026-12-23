// Shared business contracts. HTTP and application code do not import a concrete PostgreSQL adapter.
import type { OtpChallenge, OtpIssuer } from '../otp-rules.js';
import type { SessionWriter } from '../sessions/types.js';

export interface RegistrationProfile {
  displayName: string;
  dateOfBirth: string;
  region: string;
  consentVersion: string;
}

export interface AccountIdentity {
  id: string;
  email: string;
}

export interface VerifiedAccount extends AccountIdentity {
  emailVerified: true;
}
export interface SessionResponse {
  accessToken: string;
  // Present only while a teen still needs a parent's approval.
  accountState?: 'WAITING_FOR_PARENT';
  expiresIn: number;
  tokenType: 'Bearer';
  refreshToken?: string;
  // Internal transport metadata; HTTP JSON must omit this field.
  refreshExpiresIn?: number;
}
export type SessionFactory = (
  account: VerifiedAccount,
  transaction: SessionWriter,
) => SessionResponse | Promise<SessionResponse>;
export interface RegistrationPolicy {
  ageMin: number;
  ageMax: number;
  version: number;
}

/** Only these operations are available inside a locked registration transaction. */
export interface RegistrationTransaction extends SessionWriter {
  findChallenge(email: string): Promise<OtpChallenge | undefined>;
  saveChallenge(email: string, challenge: OtpChallenge): Promise<void>;
  saveAttempts(email: string, attempts: number): Promise<void>;
  consumeChallenge(email: string): Promise<void>;
  findAccount(email: string): Promise<AccountIdentity | undefined>;
  readPolicy(region?: string): Promise<RegistrationPolicy>;
  insertAccount(account: AccountIdentity, profile: RegistrationProfile, now: Date, policyVersion: number): Promise<void>;
}

export interface RegistrationRepository {
  ready(): Promise<void>;
  transaction<T>(email: string, work: (transaction: RegistrationTransaction) => Promise<T>): Promise<T>;
}

/** Public application operations consumed by routes; storage remains an implementation detail. */
export interface RegistrationOperations extends OtpIssuer {
  ready(): Promise<void>;
  verify(email: string, code: string, profile: RegistrationProfile | undefined, session: SessionFactory): Promise<SessionResponse>;
}
