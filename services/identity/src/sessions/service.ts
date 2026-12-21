import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { IdentityError } from '../registration/errors.js';
import type { VerifiedAccount } from '../registration/types.js';
import { SessionRepository } from './repository.js';
import { AccessTokens } from './tokens.js';
import type {
  AccessIdentity,
  RefreshRecord,
  SessionCredentials,
  SessionOperations,
  SessionRecord,
  SessionWriter,
} from './types.js';

/** Keep refresh plaintext out of storage; these credentials contain 256 random bits. */
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Return a stable public denial without revealing credential or database details. */
function unauthorized(): IdentityError {
  return new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');
}

/** Coordinate credential rules and persistence; HTTP cookies and SQL stay in separate modules. */
export class SessionService implements SessionOperations {
  /** Use a fixed absolute login lifetime; rotation never extends the family indefinitely. */
  constructor(
    private readonly repository: SessionRepository,
    private readonly tokens: AccessTokens,
    private readonly now: () => number = Date.now,
    private readonly lifetimeMs = 30 * 24 * 60 * 60_000,
  ) {
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) {
      throw new Error('Invalid refresh lifetime');
    }
  }

  /** Require migrated storage before accepting login/session operations. */
  async ready(): Promise<void> {
    await this.repository.ready();
  }

  /** Prepare a fresh opaque credential and the corresponding digest-only database record. */
  private generation(session: SessionRecord): { token: string; record: RefreshRecord } {
    // 32 random bytes become 43 URL-safe characters. The plaintext is returned only for delivery.
    const token = randomBytes(32).toString('base64url');

    return {
      token,
      record: {
        digest: digest(token),
        sessionId: session.id,
        // Every generation inherits the original login's absolute expiry.
        expiresAt: session.expiresAt,
        usedAt: null,
      },
    };
  }

  /** Sign within the transaction; callers expose these credentials only after commit. */
  private async response(
    session: SessionRecord,
    refreshToken: string,
  ): Promise<SessionCredentials> {
    const accessToken = await this.tokens.issue({
      accountId: session.accountId,
      sessionId: session.id,
      email: session.email,
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.tokens.lifetimeSeconds,
      refreshExpiresIn: Math.max(0, Math.floor((session.expiresAt.getTime() - this.now()) / 1000)),
    };
  }

  /** Join registration's transaction instead of committing the login on a second connection. */
  async create(account: VerifiedAccount, writer: SessionWriter): Promise<SessionCredentials> {
    // A new login gets a new family ID even when this account already has another login.
    const session: SessionRecord = {
      id: randomUUID(),
      accountId: account.id,
      email: account.email,
      expiresAt: new Date(this.now() + this.lifetimeMs),
      revokedAt: null,
    };
    const refresh = this.generation(session);
    // Prepare the signed result first; a signing failure must not leave committed session rows.
    const response = await this.response(session, refresh.token);

    await writer.createSession(session, refresh.record);
    return response;
  }

  /** Rotate once under the family lock; replay revocation must commit before the HTTP error. */
  async refresh(token: string, requestId: string = randomUUID()): Promise<SessionCredentials> {
    // Reject malformed input before attempting a database lookup; this does not establish validity.
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw unauthorized();

    const result = await this.repository.transaction(async (queries) => {
      const found = await queries.lockRefresh(digest(token));
      const now = new Date(this.now());

      if (!found || found.session.revokedAt) return undefined;

      // Destructuring gives local names to the two records returned by the repository.
      const { session, refresh } = found;

      if (refresh.usedAt) {
        // Reuse invalidates the whole family, including any newer credential already issued.
        await queries.revoke(session.id, now, requestId);
        return undefined;
      }

      if (session.expiresAt <= now || refresh.expiresAt <= now) return undefined;

      const next = this.generation(session);
      const response = await this.response(session, next.token);

      // Both writes commit together. An error restores the old generation to its prior state.
      await queries.useRefresh(refresh.digest, now);
      await queries.addRefresh(next.record);
      return response;
    });

    // Throw outside the callback so replay cannot roll back its own revocation.
    if (!result) throw unauthorized();
    return result;
  }

  /** Answer trusted workload requests without exposing account/session records. */
  async active(userId: string, sessionId: string): Promise<boolean> {
    const session = await this.repository.find(sessionId);
    return Boolean(session && session.accountId === userId && !session.revokedAt && session.expiresAt.getTime() > this.now());
  }

  /** Combine library verification with live session state for immediate Identity-side revocation. */
  async authenticate(token: string): Promise<AccessIdentity> {
    let identity: AccessIdentity;

    try {
      identity = await this.tokens.verify(token);
    } catch {
      throw unauthorized();
    }

    // Signature validity alone does not say whether this login has since been revoked.
    const session = await this.repository.find(identity.sessionId);

    // Bind token identity back to the stored account as well as checking deadline/revocation.
    if (!session || session.revokedAt || session.expiresAt.getTime() <= this.now() ||
      session.accountId !== identity.accountId || session.email !== identity.email) {
      throw unauthorized();
    }

    return identity;
  }

  /** Revoke the current family; valid signed tokens from other logins are unaffected. */
  async logout(token: string, requestId: string = randomUUID()): Promise<void> {
    const identity = await this.authenticate(token);

    await this.repository.transaction(async (queries) => {
      await queries.revoke(identity.sessionId, new Date(this.now()), requestId);
    });
  }
}
