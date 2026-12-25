import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { TOTP, Secret } from 'otpauth';
import { validGrant, type PolicyGrant } from '../../../packages/member-auth/admin.js';
import { uuid } from '../../../packages/member-auth/server.js';
import type { SessionOperations } from './sessions/types.js';
import type { AccessTokens } from './sessions/tokens.js';
import { IdentityError } from './registration/errors.js';

/** One entry in the operator's admin file: who, their authenticator secret and their permissions. */
interface ProvisionedAdmin {
  accountId: string;
  secret: string;
  grants: PolicyGrant[];
}

/** File provisioning is operator-owned; no public enrollment or self-granted authority. */
export class AdminService {
  constructor(
    private readonly pool: Pool,
    private readonly sessions: SessionOperations,
    private readonly tokens: AccessTokens,
    private readonly grantsFile: string,
  ) {}

  /** Check an admin token, its live session and its scope; return the admin's account id. */
  async authorize(
    token: string,
    scope: import('../../../packages/member-auth/admin.js').PolicyScope,
  ) {
    const { permits } = await import('../../../packages/member-auth/admin.js');

    const actor = await this.tokens.verifyAdmin(token).catch(() => {
      throw new IdentityError(403, 'ADMIN_REQUIRED', 'Admin access required');
    });

    const active = await this.pool.query(
      'SELECT 1 FROM identity.sessions WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL AND expires_at>now()',
      [actor.sessionId, actor.userId],
    );

    if (!active.rowCount) throw new IdentityError(401, 'INVALID_SESSION', 'Session expired');

    if (!permits(actor, 'identity', scope)) {
      throw new IdentityError(403, 'ADMIN_SCOPE_DENIED', 'Scope denied');
    }

    return actor.userId;
  }

  /** Turn a normal session plus an authenticator code into a 5-minute admin token. */
  async elevate(token: string, code: string): Promise<{ accessToken: string; expiresIn: number }> {
    const identity = await this.sessions.authenticate(token);
    const raw = readFileSync(this.grantsFile, 'utf8');
    if (Buffer.byteLength(raw) > 1_048_576) throw new Error('Admin provisioning is too large');
    const provisioned: unknown = JSON.parse(raw);

    if (
      !Array.isArray(provisioned) ||
      provisioned.length > 1000 ||
      !provisioned.every(
        value =>
          value &&
          uuid.test(value.accountId) &&
          typeof value.secret === 'string' &&
          /^[A-Z2-7]{32,128}$/.test(value.secret) &&
          Array.isArray(value.grants) &&
          value.grants.length > 0 &&
          value.grants.length <= 32 &&
          value.grants.every(validGrant),
      )
    ) {
      throw new Error('Invalid admin provisioning');
    }

    if (new Set(provisioned.map(value => value.accountId)).size !== provisioned.length) {
      throw new Error('Duplicate admin provisioning');
    }

    const admin = (provisioned as ProvisionedAdmin[]).find(
      value => value.accountId === identity.accountId,
    );

    if (!admin) throw new IdentityError(403, 'ADMIN_REQUIRED', 'Admin access required');

    // Count guesses per account in a 5-minute window before checking the code.
    const attempt = await this.pool.query<{ attempts: number }>(
      `INSERT INTO identity.admin_mfa_state(account_id,attempts) VALUES($1,1)
       ON CONFLICT(account_id) DO UPDATE SET
       attempts=CASE WHEN admin_mfa_state.window_started_at < clock_timestamp()-interval '5 minutes'
         THEN 1 ELSE admin_mfa_state.attempts+1 END,
       window_started_at=CASE WHEN admin_mfa_state.window_started_at < clock_timestamp()-interval '5 minutes'
         THEN clock_timestamp() ELSE admin_mfa_state.window_started_at END RETURNING attempts`,
      [identity.accountId],
    );

    if (attempt.rows[0].attempts > 5) {
      throw new IdentityError(429, 'MFA_RATE_LIMITED', 'Try again later');
    }

    const timestamp = Date.now();

    const totp = new TOTP({
      secret: Secret.fromBase32(admin.secret),
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });

    // window: 1 also accepts the previous and next 30-second code, for clock drift.
    const delta = /^\d{6}$/.test(code)
      ? totp.validate({ token: code, timestamp, window: 1 })
      : null;

    if (delta === null) throw new IdentityError(401, 'INVALID_MFA', 'Invalid authentication code');
    const counter = totp.counter({ timestamp }) + delta;

    // Each time step can be used once, so a seen code cannot be replayed.
    const consumed = await this.pool.query(
      'UPDATE identity.admin_mfa_state SET last_counter=$2 WHERE account_id=$1 AND last_counter<$2 RETURNING account_id',
      [identity.accountId, counter],
    );

    if (!consumed.rowCount) {
      throw new IdentityError(401, 'INVALID_MFA', 'Invalid authentication code');
    }

    // Recheck logout after MFA I/O, before issuing the short-lived elevated credential.
    await this.sessions.authenticate(token);

    return { accessToken: await this.tokens.issueAdmin(identity, admin.grants), expiresIn: 300 };
  }
}
