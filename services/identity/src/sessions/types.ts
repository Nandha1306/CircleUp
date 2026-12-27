// Type-only imports describe data; they do not run registration code or query PostgreSQL.
import type { GuardianFacts } from '../guardians/rules.js';
import type { SessionResponse, VerifiedAccount } from '../registration/types.js';

/** One login family; email is joined from accounts when reading, rather than copied into sessions. */
export interface SessionRecord {
  // Identifies this login, while accountId identifies the person across multiple logins.
  id: string;
  accountId: string;
  email: string;
  // Absolute family deadline: refreshing does not move it forward.
  expiresAt: Date;
  // null means no revocation has been recorded; expiry must still be checked separately.
  revokedAt: Date | null;
}

/** One refresh generation; multiple used/current generations can belong to the same login. */
export interface RefreshRecord {
  // Database lookup uses this digest, never the usable plaintext credential.
  digest: string;
  sessionId: string;
  expiresAt: Date;
  // null means unused; a recorded timestamp allows later reuse to be detected.
  usedAt: Date | null;
}

/** Minimal write capability passed from registration's already-open transaction. */
export interface SessionWriter {
  /** Persist the family and first generation atomically on the caller's connection. */
  createSession(session: SessionRecord, refresh: RefreshRecord): Promise<void>;
  /** Lock the account for this login and read what decides whether a parent is still needed. */
  lockGuardianFacts(accountId: string, now?: Date): Promise<GuardianFacts>;
}

/** Internal issuance result: mobile may receive refreshToken; browser transport removes it from JSON. */
export interface SessionCredentials extends SessionResponse {
  refreshToken: string;
}

/** Identity extracted from a verified token; this shape contains neither DOB nor admin authority. */
export interface AccessIdentity {
  accountId: string;
  sessionId: string;
  email: string;
}

/** Application operations available to HTTP handlers; interfaces themselves perform no runtime checks. */
export interface SessionOperations {
  /** Confirm the session schema is available. */
  ready(): Promise<void>;
  /** Create a login inside registration's transaction. */
  create(account: VerifiedAccount, writer: SessionWriter): Promise<SessionCredentials>;
  /** Replace an unused refresh credential or persist revocation after replay. */
  refresh(token: string, requestId?: string): Promise<SessionCredentials>;
  /** Verify the access token and confirm its stored login remains active. */
  authenticate(token: string): Promise<AccessIdentity>;
  /** Same check, but also accept a teen who is waiting for a parent. */
  authenticateWaiting(token: string): Promise<AccessIdentity>;
  /** Revoke the login identified by the supplied access token. */
  logout(token: string, requestId?: string): Promise<void>;
}
