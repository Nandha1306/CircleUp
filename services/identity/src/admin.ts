import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { TOTP, Secret } from 'otpauth';
import { validGrant, type PolicyGrant } from '../../../packages/member-auth/admin.js';
import { uuid } from '../../../packages/member-auth/server.js';
import type { SessionOperations } from './sessions/types.js';
import type { AccessTokens } from './sessions/tokens.js';
import { IdentityError } from './registration/errors.js';
import { AdminUsers } from './admin-users.js';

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
    const actor = await this.activeActor(token);

    if (!permits(actor, 'identity', scope)) {
      throw new IdentityError(403, 'ADMIN_SCOPE_DENIED', 'Scope denied');
    }

    return actor.userId;
  }

  /** Verify the elevated admin token and ensure both its session and account are still active. */
  private async activeActor(token: string) {
    const actor = await this.tokens.verifyAdmin(token).catch(() => {
      throw new IdentityError(403, 'ADMIN_REQUIRED', 'Admin access required');
    });

    const active = await this.pool.query(
      `SELECT 1 FROM identity.sessions s JOIN identity.accounts a ON a.id=s.account_id
       WHERE s.id=$1 AND s.account_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND NOT a.suspended`,
      [actor.sessionId, actor.userId],
    );

    if (!active.rowCount) throw new IdentityError(401, 'INVALID_SESSION', 'Session expired');

    return actor;
  }

  /** Load and validate the operator-managed admin provisioning file. */
  private provisioning(): ProvisionedAdmin[] {
    const raw = readFileSync(this.grantsFile, 'utf8');
    if (Buffer.byteLength(raw) > 1_048_576) throw new Error('Admin provisioning is too large');
    const provisioned: unknown = JSON.parse(raw);

    if (
      !Array.isArray(provisioned) ||
      provisioned.length > 1000 ||
      !provisioned.every(
        value =>
          value &&
          typeof value.accountId === 'string' &&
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

    if (
      new Set(provisioned.map(value => value.accountId.toLowerCase())).size !== provisioned.length
    ) {
      throw new Error('Duplicate admin provisioning');
    }

    return provisioned;
  }

  /** Intersect token grants with live provisioning so revoked permissions stop immediately. */
  private async userAccess(token: string) {
    const actor = await this.activeActor(token);
    const admins = this.provisioning();
    const current = admins.find(row => row.accountId.toLowerCase() === actor.userId);

    // Revoked grants stop immediately. Newly assigned grants require fresh MFA.
    const grants = actor.grants.filter(grant =>
      current?.grants.some(
        live => live.domain === grant.domain && live.type === grant.type && live.id === grant.id,
      ),
    );

    return {
      actor: { ...actor, grants },
      adminIds: new Set(admins.map(row => row.accountId.toLowerCase())),
    };
  }

  /** List users visible to the authenticated admin's users.read scope. */
  async listUsers(token: string, query: unknown) {
    const { actor } = await this.userAccess(token);

    return new AdminUsers(this.pool).list(actor, query);
  }

  async reportNames(token: string, body: unknown) {
    const { actor } = await this.userAccess(token);

    return new AdminUsers(this.pool).reportNames(actor, body);
  }

  /** Count the accounts visible to the authenticated admin's users.read scope. */
  async accountTotals(token: string) {
    const { actor } = await this.userAccess(token);

    return new AdminUsers(this.pool).totals(actor);
  }

  /** Suspend or reinstate a user within the authenticated admin's users.moderate scope. */
  async moderateUser(token: string, id: string, key: unknown, body: unknown, requestId: string) {
    const { actor, adminIds } = await this.userAccess(token);

    return new AdminUsers(this.pool).moderate(actor, id, key, body, adminIds, requestId);
  }

  /** Turn a normal session plus an authenticator code into a 5-minute admin token. */
  async elevate(token: string, code: string): Promise<{ accessToken: string; expiresIn: number }> {
    const identity = await this.sessions.authenticate(token);
    const admin = this.provisioning().find(
      value => value.accountId.toLowerCase() === identity.accountId,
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
