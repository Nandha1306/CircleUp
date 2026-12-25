import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { SessionRepository } from '../services/identity/src/sessions/repository.js';
import { SessionService } from '../services/identity/src/sessions/service.js';
import { AdminService } from '../services/identity/src/admin.js';
import { PublicActorVerifier } from '../packages/member-auth/server.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')(
  'Admin user management with real PostgreSQL',
  () => {
    let pool: ReturnType<typeof createIdentityPool>;
    let registration: RegistrationService;
    let sessions: SessionService;
    let admin: AdminService;
    let keys: Awaited<ReturnType<typeof testTokens>>;
    let grantsDir: string;
    let grantsFile: string;
    const emails: string[] = [];
    const region = 'QX';
    const otherRegion = 'QY';
    const provisioned: Array<{
      accountId: string;
      secret: string;
      grants: Array<{ domain: string; type: 'global' | 'region'; id?: string }>;
    }> = [];

    function writeGrants() {
      writeFileSync(grantsFile, JSON.stringify(provisioned));
    }

    async function createUser(userRegion: string, displayName: string) {
      const email = `${randomUUID()}@example.test`;
      emails.push(email);
      await registration.issue(email);
      const created = await registration.verify(
        email,
        '012345',
        { displayName, dateOfBirth: '2000-01-01', region: userRegion, consentVersion: 'v1' },
        (account, transaction) => sessions.create(account, transaction),
      );
      const identity = await sessions.authenticate(created.accessToken);
      return { email, userId: identity.accountId, ...created };
    }

    async function createAdmin(
      userRegion: string,
      grants: Array<{ domain: string; type: 'global' | 'region'; id?: string }>,
    ) {
      const user = await createUser(userRegion, 'Admin ' + randomUUID().slice(0, 6));
      const secret = new Secret({ size: 20 });
      provisioned.push({ accountId: user.userId, secret: secret.base32, grants });
      writeGrants();
      const code = new TOTP({ secret }).generate();
      const elevated = await admin.elevate(user.accessToken, code);
      return { ...user, adminToken: elevated.accessToken, secret };
    }

    beforeAll(async () => {
      pool = createIdentityPool();
      await migrateIdentity(pool);
      keys = await testTokens();
      sessions = new SessionService(new SessionRepository(pool), keys.tokens);
      registration = new RegistrationService(
        new PostgresRegistrationRepository(pool),
        randomBytes(32),
        { generateCode: () => '012345' },
      );
      grantsDir = mkdtempSync(join(tmpdir(), 'circleup-admin-users-db-'));
      grantsFile = join(grantsDir, 'admin-grants.json');
      writeGrants();
      admin = new AdminService(pool, sessions, keys.tokens, grantsFile);
    });

    afterAll(async () => {
      if (grantsDir) rmSync(grantsDir, { recursive: true, force: true });
      if (!pool) return;
      try {
        await pool.query(
          'DELETE FROM identity.user_moderation_audit WHERE actor_id IN (SELECT id FROM identity.accounts WHERE email=ANY($1::text[])) OR target_id IN (SELECT id FROM identity.accounts WHERE email=ANY($1::text[]))',
          [emails],
        );
        await pool.query(
          'DELETE FROM identity.user_moderation_idempotency WHERE actor_id IN (SELECT id FROM identity.accounts WHERE email=ANY($1::text[]))',
          [emails],
        );
        await pool.query(
          'DELETE FROM identity.admin_mfa_state WHERE account_id IN (SELECT id FROM identity.accounts WHERE email=ANY($1::text[]))',
          [emails],
        );
        await pool.query('DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])', [
          emails,
        ]);
        await pool.query('DELETE FROM identity.accounts WHERE email=ANY($1::text[])', [emails]);
      } finally {
        await pool.end();
      }
    });

    it('enforces dedicated permissions, regional scope, pagination and input validation', async () => {
      const targetA = await createUser(region, 'Target A');
      const targetB = await createUser(region, 'Target B');
      const outside = await createUser(otherRegion, 'Outside User');
      const reader = await createAdmin(region, [{ domain: 'users.read', type: 'region', id: region }]);
      const policyOnly = await createAdmin(region, [{ domain: 'identity', type: 'global' }]);
      const moderateOnly = await createAdmin(region, [
        { domain: 'users.moderate', type: 'region', id: region },
      ]);
      const globalAdmin = await createAdmin('IN', [
        { domain: 'users.read', type: 'global' },
        { domain: 'users.moderate', type: 'global' },
      ]);

      // Policy-only and moderate-only admins cannot list users.
      await expect(admin.listUsers(policyOnly.adminToken, {})).rejects.toMatchObject({
        status: 403,
        code: 'ADMIN_SCOPE_DENIED',
      });
      await expect(admin.listUsers(moderateOnly.adminToken, {})).rejects.toMatchObject({
        status: 403,
        code: 'ADMIN_SCOPE_DENIED',
      });

      // Invalid pagination parameters fail with 400.
      await expect(admin.listUsers(reader.adminToken, { limit: 101 })).rejects.toMatchObject({
        status: 400,
      });
      await expect(admin.listUsers(reader.adminToken, { cursor: 'not-valid' })).rejects.toMatchObject({
        status: 400,
      });

      // Regional reader sees only its region and paginates deterministically.
      const seenIds: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await admin.listUsers(reader.adminToken, { limit: 1, ...(cursor && { cursor }) });
        expect(page.items).toHaveLength(1);
        expect(Object.keys(page.items[0]).sort()).toEqual(['displayName', 'id', 'status']);
        seenIds.push(page.items[0].id);
        cursor = page.nextCursor;
      } while (cursor);

      expect(seenIds).toContain(targetA.userId);
      expect(seenIds).toContain(targetB.userId);
      expect(seenIds).not.toContain(outside.userId);

      // Global reader sees both regions.
      const all = await admin.listUsers(globalAdmin.adminToken, { limit: 100 });
      expect(all.items.map(item => item.id)).toContain(outside.userId);

      // Policy-only and read-only admins cannot moderate.
      await expect(
        admin.moderateUser(policyOnly.adminToken, targetA.userId, randomUUID(), {
          action: 'suspend',
          reason: 'Denied policy-only',
        }, 'req-policy'),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        admin.moderateUser(reader.adminToken, targetA.userId, randomUUID(), {
          action: 'suspend',
          reason: 'Denied read-only',
        }, 'req-read'),
      ).rejects.toMatchObject({ status: 403 });

      // Regional moderator gets 404 on out-of-region user.
      await expect(
        admin.moderateUser(moderateOnly.adminToken, outside.userId, randomUUID(), {
          action: 'suspend',
          reason: 'Out of region',
        }, 'req-outside'),
      ).rejects.toMatchObject({ status: 404, code: 'USER_NOT_FOUND' });

      // Self-suspension is blocked.
      await expect(
        admin.moderateUser(globalAdmin.adminToken, globalAdmin.userId, randomUUID(), {
          action: 'suspend',
          reason: 'Self test',
        }, 'req-self'),
      ).rejects.toMatchObject({ status: 403, code: 'SELF_SUSPENSION_DENIED' });

      // Blank reason is rejected.
      await expect(
        admin.moderateUser(moderateOnly.adminToken, targetA.userId, randomUUID(), {
          action: 'suspend',
          reason: '   ',
        }, 'req-blank'),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('suspends transactionally, revokes sessions, enforces idempotency and protects admins', async () => {
      const target = await createUser(region, 'Suspend Target');
      const otherAdmin = await createAdmin(region, [{ domain: 'users.read', type: 'region', id: region }]);
      const regionalMod = await createAdmin(region, [
        { domain: 'users.moderate', type: 'region', id: region },
      ]);
      const globalAdmin = await createAdmin('IN', [
        { domain: 'users.read', type: 'global' },
        { domain: 'users.moderate', type: 'global' },
      ]);

      // Create a second active session for target.
      await pool.query('DELETE FROM identity.email_challenges WHERE email=$1', [target.email]);
      await registration.issue(target.email);
      const second = await registration.verify(
        target.email,
        '012345',
        { displayName: 'Suspend Target', dateOfBirth: '2000-01-01', region, consentVersion: 'v1' },
        (account, transaction) => sessions.create(account, transaction),
      );

      // Concurrent identical suspension requests + retry create exactly 1 audit row.
      const idemKey = randomUUID();
      const submit = () =>
        admin.moderateUser(
          regionalMod.adminToken,
          target.userId,
          idemKey,
          { action: 'suspend', reason: 'Safety check' },
          'req-suspend',
        );
      const [first, concurrent] = await Promise.all([submit(), submit()]);
      const replayed = await submit();
      expect([first, concurrent, replayed]).toEqual([
        { id: target.userId, displayName: 'Suspend Target', status: 'suspended' },
        { id: target.userId, displayName: 'Suspend Target', status: 'suspended' },
        { id: target.userId, displayName: 'Suspend Target', status: 'suspended' },
      ]);

      // Reusing the same idempotency key with a different action returns 409.
      await expect(
        admin.moderateUser(
          regionalMod.adminToken,
          target.userId,
          idemKey,
          { action: 'reinstate', reason: 'Safety check' },
          'req-conflict',
        ),
      ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

      // Audit record persisted accurately.
      const audit = await pool.query(
        'SELECT actor_id, target_id, action, reason, request_id, created_at FROM identity.user_moderation_audit WHERE target_id=$1',
        [target.userId],
      );
      expect(audit.rowCount).toBe(1);
      expect(audit.rows[0]).toMatchObject({
        actor_id: regionalMod.userId,
        target_id: target.userId,
        action: 'suspend',
        reason: 'Safety check',
        request_id: 'req-suspend',
      });
      expect(audit.rows[0].created_at).toBeTruthy();

      // Both sessions revoked with outbox events.
      const revoked = await pool.query(
        'SELECT s.id FROM identity.sessions s JOIN identity.event_outbox o ON o.session_id=s.id WHERE s.account_id=$1 AND s.revoked_at IS NOT NULL',
        [target.userId],
      );
      expect(revoked.rowCount).toBe(2);

      // Identity immediately rejects already-issued access token and refresh token.
      await expect(sessions.authenticate(target.accessToken)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(second.refreshToken!)).rejects.toMatchObject({ status: 401 });

      // Stateless verifier used by downstream services still accepts the unexpired ES256 JWT.
      const stateless = new PublicActorVerifier({
        publicKey: keys.configuration.publicKey,
        issuer: keys.configuration.issuer,
        audience: keys.configuration.audience,
        keyId: keys.configuration.keyId,
      });
      expect((await stateless.verify(target.accessToken)).userId).toBe(target.userId);

      // Suspended user cannot sign in again.
      await pool.query('DELETE FROM identity.email_challenges WHERE email=$1', [target.email]);
      await registration.issue(target.email);
      await expect(
        registration.verify(
          target.email,
          '012345',
          { displayName: 'Suspend Target', dateOfBirth: '2000-01-01', region, consentVersion: 'v1' },
          (account, transaction) => sessions.create(account, transaction),
        ),
      ).rejects.toMatchObject({ status: 403 });

      // Reinstate does not restore revoked sessions, and fresh sign-in works again.
      const reinstated = await admin.moderateUser(
        regionalMod.adminToken,
        target.userId,
        randomUUID(),
        { action: 'reinstate', reason: 'Resolved' },
        'req-reinstate',
      );
      expect(reinstated.status).toBe('active');
      await expect(sessions.authenticate(target.accessToken)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(second.refreshToken!)).rejects.toMatchObject({ status: 401 });

      await pool.query('DELETE FROM identity.email_challenges WHERE email=$1', [target.email]);
      await registration.issue(target.email);
      const fresh = await registration.verify(
        target.email,
        '012345',
        { displayName: 'Suspend Target', dateOfBirth: '2000-01-01', region, consentVersion: 'v1' },
        (account, transaction) => sessions.create(account, transaction),
      );
      expect((await sessions.authenticate(fresh.accessToken)).accountId).toBe(target.userId);

      // Regional moderator cannot suspend OR reinstate another administrator.
      await expect(
        admin.moderateUser(
          regionalMod.adminToken,
          otherAdmin.userId,
          randomUUID(),
          { action: 'suspend', reason: 'Attempt regional admin suspend' },
          'req-admin-susp',
        ),
      ).rejects.toMatchObject({ status: 403, code: 'ADMIN_SCOPE_DENIED' });

      await admin.moderateUser(
        globalAdmin.adminToken,
        otherAdmin.userId,
        randomUUID(),
        { action: 'suspend', reason: 'Global admin suspend' },
        'req-global-susp',
      );
      await expect(
        admin.moderateUser(
          regionalMod.adminToken,
          otherAdmin.userId,
          randomUUID(),
          { action: 'reinstate', reason: 'Attempt regional admin reinstate' },
          'req-admin-reinst',
        ),
      ).rejects.toMatchObject({ status: 403, code: 'ADMIN_SCOPE_DENIED' });

      // Existing policy authorization continues to work after grant updates.
      const globalPolicy = await createAdmin('IN', [{ domain: 'identity', type: 'global' }]);
      expect(await admin.authorize(globalPolicy.adminToken, { type: 'global' })).toBe(
        globalPolicy.userId,
      );

      // Removing a grant from admin-grants.json stops access immediately.
      provisioned.splice(
        provisioned.findIndex(entry => entry.accountId === globalAdmin.userId),
        1,
      );
      writeGrants();
      await expect(admin.listUsers(globalAdmin.adminToken, {})).rejects.toMatchObject({
        status: 403,
        code: 'ADMIN_SCOPE_DENIED',
      });
    });
  },
);
