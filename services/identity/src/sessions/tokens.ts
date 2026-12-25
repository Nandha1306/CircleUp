import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { CryptoKey } from 'jose';
import type { AccessIdentity } from './types.js';
import { PublicAdminVerifier, type PolicyGrant } from '../../../../packages/member-auth/admin.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trusted server configuration, not values accepted from an incoming JWT. */
export interface TokenConfiguration {
  // The private key signs and stays secret; consumers can receive the public verification key.
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  // Issuer identifies who issued the token; audience identifies its intended consumers.
  issuer: string;
  audience: string;
  keyId: string;
  lifetimeSeconds?: number;
  // Optional injected clock returns epoch milliseconds for deterministic tests.
  now?: () => number;
}

/** Delegate cryptography to jose and enforce the same claim contract on every read. */
export class AccessTokens {
  readonly lifetimeSeconds: number;
  private readonly now: () => number;

  /** Check an admin token with the same rules other services use. */
  verifyAdmin(token: string) {
    return new PublicAdminVerifier(this.configuration).verify(token);
  }

  /** Keep signing policy explicit; callers cannot choose an algorithm from token input. */
  constructor(private readonly configuration: TokenConfiguration) {
    this.lifetimeSeconds = configuration.lifetimeSeconds ?? 900;
    this.now = configuration.now ?? Date.now;

    if (
      !configuration.issuer ||
      !configuration.audience ||
      !configuration.keyId ||
      !Number.isSafeInteger(this.lifetimeSeconds) ||
      this.lifetimeSeconds <= 0
    ) {
      throw new Error('Invalid access-token configuration');
    }
  }

  /**
   * Issue a member access token containing verified contact and session ID, never DOB or age.
   * A waiting teen gets another purpose and audience, so every other service refuses the token.
   */
  async issue(identity: AccessIdentity, waiting = false): Promise<string> {
    // JWT NumericDate claims use seconds; Date.now supplies milliseconds.
    const issuedAt = Math.floor(this.now() / 1000);

    // sid identifies the login family; sub below identifies the account.
    return new SignJWT({
        sid: identity.sessionId,
        email: identity.email,
        email_verified: true,
      })
        // The library signs this header too: algorithm, token purpose and configured key label.
        .setProtectedHeader({
          alg: 'ES256',
          typ: waiting ? 'waiting+jwt' : 'at+jwt',
          kid: this.configuration.keyId,
        })
        .setIssuer(this.configuration.issuer)
        .setAudience(this.configuration.audience + (waiting ? ':waiting' : ''))
        .setSubject(identity.accountId)
        // jti gives this individual access token its own identifier; it is not the family ID.
        .setJti(randomUUID())
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + this.lifetimeSeconds)
        .sign(this.configuration.privateKey);
  }

  /** Issue the 5-minute admin token; grants list what this admin may manage. */
  async issueAdmin(identity: AccessIdentity, grants: PolicyGrant[]): Promise<string> {
    const issuedAt = Math.floor(this.now() / 1000);

    return new SignJWT({ sid: identity.sessionId, grants, amr: ['otp', 'totp'] })
      .setProtectedHeader({ alg: 'ES256', typ: 'admin+jwt', kid: this.configuration.keyId })
      .setIssuer(this.configuration.issuer)
      .setAudience(this.configuration.audience + ':admin')
      .setSubject(identity.accountId)
      .setJti(randomUUID())
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 300)
      .sign(this.configuration.privateKey);
  }

  /** Verify signature, purpose and trusted claims before exposing an identity to application code. */
  async verify(token: string, waiting = false): Promise<AccessIdentity> {
    // Await library verification before trusting payload fields; decoding alone is insufficient.
    const { payload, protectedHeader } = await jwtVerify(token, this.configuration.publicKey, {
      algorithms: ['ES256'],
      typ: waiting ? 'waiting+jwt' : 'at+jwt',
      issuer: this.configuration.issuer,
      audience: this.configuration.audience + (waiting ? ':waiting' : ''),
      requiredClaims: ['sub', 'sid', 'email', 'email_verified', 'iat', 'exp', 'jti'],
      currentDate: new Date(this.now()),
      clockTolerance: 0,
    });

    // Presence checks above do not establish every field's type or our business meaning.
    if (
      protectedHeader.kid !== this.configuration.keyId ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.sid !== 'string' ||
      !payload.sid ||
      !uuid.test(payload.sub) ||
      !uuid.test(payload.sid) ||
      typeof payload.email !== 'string' ||
      !payload.email ||
      payload.email_verified !== true ||
      typeof payload.jti !== 'string' ||
      !payload.jti ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      payload.iat > Math.floor(this.now() / 1000) ||
      payload.exp <= payload.iat
    ) {
      throw new Error('Invalid access-token claims');
    }

    // Return only the fields application code needs; active-session lookup happens in the service.
    return {
      accountId: payload.sub,
      sessionId: payload.sid,
      email: payload.email,
    };
  }
}
