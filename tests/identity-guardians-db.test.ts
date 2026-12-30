import { randomBytes, randomUUID } from 'node:crypto';
import { rmSync, readFileSync, readdirSync } from 'node:fs';
import { changeParentLock, parentLockState, readPreferenceState } from '../services/notifications/src/parent-locks.js';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PublicActorVerifier } from '../packages/member-auth/server.js';
import { PostgresEligibilityAccounts } from '../services/identity/src/eligibility/repository.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { GuardianRepository } from '../services/identity/src/guardians/repository.js';
import { GuardianService } from '../services/identity/src/guardians/service.js';
import { PostgresDisplayNames } from '../services/identity/src/profile-repository.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import { register } from '../services/identity/src/routes.js';
import { SessionRepository } from '../services/identity/src/sessions/repository.js';
import { SessionService } from '../services/identity/src/sessions/service.js';
import { testCertificates, testTokens } from './helpers/identity-fixtures.js';

const DAY = 24 * 60 * 60_000;
const teenBirthDate = `${new Date().getUTCFullYear() - 15}-01-01`;
const adultBirthDate = '1980-01-01';
// A private region lets this file accept teens without changing the shared global age policy.
const region = 'QT';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('teen accounts and parent links', () => {
  let pool: ReturnType<typeof createIdentityPool>;
  let sessions: SessionService;
  let registration: RegistrationService;
  let guardians: GuardianService;
  let app: FastifyInstance;
  let otherServices: PublicActorVerifier;
  let now = 0;
  const emails: string[] = [];

  function newEmail(): string {
    const email = `${randomUUID()}@example.test`;
    emails.push(email);
    return email;
  }

  async function issueCode(email: string): Promise<string> {
    const issued = await registration.issue(email);
    if (!issued.issued) throw new Error('Expected a sign-in code');
    return issued.code;
  }

  /** Sign in with a real code; the first call for an email also creates the account. */
  async function login(email: string, dateOfBirth = adultBirthDate) {
    // Step past the resend cooldown so one test can sign in several times.
    now += 61_000;
    return registration.verify(email, await issueCode(email),
      { displayName: 'Person', dateOfBirth, region, consentVersion: 'v1' },
      (account, writer) => sessions.create(account, writer));
  }

  async function person(dateOfBirth: string) {
    const email = newEmail();
    const session = await login(email, dateOfBirth);
    const { accountId } = await sessions.authenticateWaiting(session.accessToken);
    return { email, session, id: accountId };
  }

  /** Create a teen and a parent whose link is already approved. */
  async function family() {
    const teen = await person(teenBirthDate);
    const parent = await person(adultBirthDate);
    const { link } = await guardians.request(teen.id, parent.email);
    await guardians.answer(parent.id, link.id, 'accept', 'v1', 'request-accept');
    return { teen, parent, link };
  }

  async function consents(linkId: string) {
    return (await pool.query<{ action: string }>(
      'SELECT action FROM identity.guardian_consents WHERE link_id=$1 ORDER BY created_at,id', [linkId],
    )).rows.map(row => row.action);
  }

  function call(method: 'GET' | 'POST' | 'DELETE', path: string, token: string, payload?: object) {
    return app.inject({
      method,
      url: '/v1/auth/' + path,
      headers: { 'x-circleup-client': 'mobile', authorization: `Bearer ${token}` },
      payload,
    });
  }

  beforeAll(async () => {
    pool = createIdentityPool();
    await migrateIdentity(pool);
    await pool.query(`INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
      VALUES('region',$1,1,13,90) ON CONFLICT DO NOTHING`, [region]);

    const keys = await testTokens(() => now);
    otherServices = new PublicActorVerifier(keys.configuration);
    sessions = new SessionService(new SessionRepository(pool), keys.tokens, () => now);
    guardians = new GuardianService(new GuardianRepository(pool), () => now);
    registration = new RegistrationService(new PostgresRegistrationRepository(pool), randomBytes(32), {
      now: () => now,
    });
    app = Fastify();
    register(app, {
      pool, registration, sessions, guardians, delivery: { send: async () => {} }, webOrigin: 'https://localhost',
      session: (account, writer) => sessions.create(account, writer),
    });
  });

  // The shared verifier reads the real clock, so start early enough to step past code cooldowns.
  beforeEach(() => { now = Date.now() - 10 * 60_000; });

  afterAll(async () => {
    try {
      await app.close();
      await pool.query('DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])', [emails]);
      await pool.query('DELETE FROM identity.accounts WHERE email=ANY($1::text[])', [emails]);
      await pool.query("DELETE FROM identity.policies WHERE scope_type='region' AND scope_id=$1", [region]);
    } finally {
      await pool.end();
    }
  });

  it('gives a new teen a login that no other service or member route accepts', async () => {
    const { session } = await person(teenBirthDate);

    expect(session.accountState).toBe('WAITING_FOR_PARENT');
    expect(await otherServices.verify(session.accessToken).catch(() => 'refused')).toBe('refused');
    await expect(sessions.authenticate(session.accessToken))
      .rejects.toMatchObject({ status: 403, code: 'PARENT_APPROVAL_REQUIRED' });
    expect((await call('GET', 'guardianship', session.accessToken)).json())
      .toEqual({ accountState: 'WAITING_FOR_PARENT', guardians: [], requests: [], children: [] });
    expect((await call('DELETE', 'session', session.accessToken)).statusCode).toBe(204);
    expect((await call('GET', 'guardianship', session.accessToken)).statusCode).toBe(401);
  });

  it('leaves adult logins unchanged', async () => {
    const { session, id } = await person(adultBirthDate);

    expect(session).not.toHaveProperty('accountState');
    expect(await otherServices.verify(session.accessToken)).toMatchObject({ userId: id });
  });

  it('opens the app after the invited parent accepts, over the real HTTP routes', async () => {
    const teen = await person(teenBirthDate);
    const parent = await person(adultBirthDate);

    const asked = await call('POST', 'guardian-links', teen.session.accessToken, { email: parent.email });
    expect(asked.statusCode).toBe(201);
    expect((await call('POST', 'guardian-links', teen.session.accessToken, { email: parent.email })).statusCode).toBe(200);

    const seen = (await call('GET', 'guardianship', parent.session.accessToken)).json();
    expect(seen.requests).toMatchObject([{ id: asked.json().id, child: { email: teen.email } }]);
    expect(JSON.stringify(seen)).not.toContain(teenBirthDate);

    const decision = `guardian-links/${asked.json().id}/decision`;
    expect((await call('POST', decision, parent.session.accessToken, { decision: 'accept' })).json().code)
      .toBe('CONSENT_REQUIRED');
    expect((await call('POST', decision, parent.session.accessToken,
      { decision: 'accept', consentVersion: 'v1' })).statusCode).toBe(204);

    const refreshed = await call('POST', 'session/refresh', '', { refreshToken: teen.session.refreshToken });
    expect(refreshed.json()).not.toHaveProperty('accountState');
    expect(await otherServices.verify(refreshed.json().accessToken)).toMatchObject({ userId: teen.id });
    expect((await call('GET', 'guardianship', parent.session.accessToken)).json().children)
      .toMatchObject([{ child: { id: teen.id } }]);
    expect(await guardians.isGuardian(parent.id, teen.id)).toBe(true);
    expect(await guardians.isGuardian(teen.id, parent.id)).toBe(false);
  });

  it('hides a request from strangers and never lets a teen approve', async () => {
    const teen = await person(teenBirthDate);
    const stranger = await person(adultBirthDate);
    const otherTeen = await person(teenBirthDate);
    const { link } = await guardians.request(teen.id, otherTeen.email);

    for (const id of [stranger.id, teen.id]) {
      await expect(guardians.answer(id, link.id, 'accept', 'v1', 'r')).rejects.toMatchObject({ code: 'LINK_NOT_FOUND' });
    }
    await expect(guardians.end(stranger.id, link.id, 'r')).rejects.toMatchObject({ code: 'LINK_NOT_FOUND' });
    await expect(guardians.answer(otherTeen.id, link.id, 'accept', 'v1', 'r'))
      .rejects.toMatchObject({ code: 'ADULT_REQUIRED' });
    expect(await consents(link.id)).toEqual([]);
  });

  it('refuses requests from adults, to yourself, and above the limits', async () => {
    const adult = await person(adultBirthDate);
    const teen = await person(teenBirthDate);

    await expect(guardians.request(adult.id, newEmail())).rejects.toMatchObject({ code: 'PARENT_NOT_NEEDED' });
    await expect(guardians.request(teen.id, teen.email.toUpperCase())).rejects.toMatchObject({ code: 'OWN_EMAIL' });

    for (let count = 0; count < 5; count++) {
      const { link } = await guardians.request(teen.id, newEmail());
      if (count === 1) {
        await expect(guardians.request(teen.id, newEmail())).rejects.toMatchObject({ code: 'LINK_LIMIT_REACHED' });
      }
      if (count > 0) await guardians.end(teen.id, link.id, 'r');
    }
    await expect(guardians.request(teen.id, newEmail())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });

  it('closes an unanswered request after seven days and allows a new one', async () => {
    const teen = await person(teenBirthDate);
    const parent = await person(adultBirthDate);
    const { link } = await guardians.request(teen.id, parent.email);

    now += 7 * DAY;
    expect((await guardians.overview(parent.id)).requests).toEqual([]);
    await expect(guardians.answer(parent.id, link.id, 'accept', 'v1', 'r')).rejects.toMatchObject({ code: 'LINK_CLOSED' });
    expect((await guardians.request(teen.id, parent.email)).created).toBe(true);
  });

  it('signs the teen out everywhere when the only parent withdraws', async () => {
    const { teen, parent, link } = await family();
    const phone = await login(teen.email);
    const laptop = await login(teen.email);
    await sessions.authenticate(phone.accessToken);

    await expect(guardians.end(teen.id, link.id, 'r')).rejects.toMatchObject({ code: 'PARENT_ONLY' });
    await guardians.end(parent.id, link.id, 'request-withdraw');
    await guardians.end(parent.id, link.id, 'request-withdraw');

    for (const session of [phone, laptop]) {
      await expect(sessions.authenticate(session.accessToken)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(session.refreshToken!)).rejects.toMatchObject({ status: 401 });
    }
    const events = await pool.query(
      "SELECT 1 FROM identity.event_outbox WHERE payload->'data'->>'userId'=$1", [teen.id]);
    expect(events.rowCount).toBe(3);
    expect(await consents(link.id)).toEqual(['GRANTED', 'WITHDRAWN']);
    expect((await login(teen.email)).accountState).toBe('WAITING_FOR_PARENT');
    expect(await guardians.isGuardian(parent.id, teen.id)).toBe(false);
  });

  it('keeps the teen signed in while a second parent still approves', async () => {
    const { teen, parent, link } = await family();
    const second = await person(adultBirthDate);
    const other = await guardians.request(teen.id, second.email);
    await guardians.answer(second.id, other.link.id, 'accept', 'v1', 'r');
    const session = await login(teen.email);

    await guardians.end(parent.id, link.id, 'r');
    expect(await sessions.authenticate(session.accessToken)).toMatchObject({ accountId: teen.id });
  });

  it('records one consent when the parent taps accept twice at once', async () => {
    const teen = await person(teenBirthDate);
    const parent = await person(adultBirthDate);
    const { link } = await guardians.request(teen.id, parent.email);

    await Promise.all([1, 2, 3].map(() => guardians.answer(parent.id, link.id, 'accept', 'v1', 'r')));
    expect(await consents(link.id)).toEqual(['GRANTED']);
    await expect(guardians.answer(parent.id, link.id, 'decline', undefined, 'r'))
      .rejects.toMatchObject({ code: 'LINK_CLOSED' });
    await expect(pool.query("UPDATE identity.guardian_consents SET action='DECLINED' WHERE link_id=$1", [link.id]))
      .rejects.toThrow('cannot be changed');
  });

  it('never leaves a working login when withdrawal races with sign-in and refresh', async () => {
    for (let round = 0; round < 8; round++) {
      const { teen, parent, link } = await family();
      const open = await login(teen.email);
      now += 61_000;
      const code = await issueCode(teen.email);

      const [signedIn, refreshed] = await Promise.allSettled([
        registration.verify(teen.email, code, undefined, (account, writer) => sessions.create(account, writer)),
        sessions.refresh(open.refreshToken!),
        guardians.end(parent.id, link.id, 'r'),
      ]);
      expect((await guardians.overview(teen.id)).guardians).toEqual([]);
      for (const result of [signedIn, refreshed]) {
        if (result.status === 'fulfilled') {
          await expect(sessions.authenticate(result.value.accessToken)).rejects.toHaveProperty('status');
        }
      }
    }
  }, 30_000);

  it('stops needing a parent on the 18th birthday without any stored change', async () => {
    now = Date.parse('2026-12-24T09:00:00Z');
    const teen = await person('2008-12-25');
    const parent = await person(adultBirthDate);
    const { link } = await guardians.request(teen.id, parent.email);
    await guardians.answer(parent.id, link.id, 'accept', 'v1', 'r');
    expect((await guardians.overview(teen.id)).guardians).toHaveLength(1);
    const waiting = await person('2008-12-25');
    expect(waiting.session.accountState).toBe('WAITING_FOR_PARENT');

    now = Date.parse('2026-12-25T00:00:00Z');
    expect(await sessions.refresh(waiting.session.refreshToken!)).not.toHaveProperty('accountState');
    expect(await guardians.isGuardian(parent.id, teen.id)).toBe(false);
    expect((await guardians.overview(parent.id)).children).toEqual([]);
    expect(await guardians.overview(teen.id)).toMatchObject({ accountState: 'ACTIVE', guardians: [] });
  });

  describe('handing a link to another parent', () => {
    async function status(linkId: string) {
      return (await pool.query<{ status: string }>(
        'SELECT status FROM identity.guardian_links WHERE id=$1', [linkId],
      )).rows[0].status;
    }

    /** A family whose parent has asked a second adult to take over. */
    async function handover() {
      const all = await family();
      const next = await person(adultBirthDate);
      const { link } = await guardians.replace(all.parent.id, all.link.id, next.email);
      return { ...all, next, handover: link };
    }

    it('independently verifies replacement revocation, scoped rights and stale notification-lock cleanup', async () => {
      const { teen, parent, link } = await family();
      const next = await person(adultBirthDate);
      const outsider = await person(adultBirthDate);
      const peer = await person(teenBirthDate);
      for (const file of readdirSync('services/notifications/migrations').filter(x => x.endsWith('.sql')).sort()) {
        await pool.query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
      }
      const checker = { checkGuardian: (guardianId: string, childId: string) => guardians.isGuardian(guardianId, childId) };
      await changeParentLock(pool, parent.id, teen.id, true, checker);
      const requested = await call('POST', 'guardian-links/' + link.id + '/replacement', parent.session.accessToken, { email: next.email });
      expect(requested.statusCode).toBe(201);
      const pendingId = requested.json().id;
      expect(await guardians.isGuardian(parent.id, teen.id)).toBe(true);
      expect(await guardians.isGuardian(next.id, teen.id)).toBe(false);
      expect((await guardians.children(next.id))).toEqual([]);
      const noConsent = await call('POST', 'guardian-links/' + pendingId + '/decision', next.session.accessToken, { decision: 'accept' });
      expect(noConsent.statusCode).toBe(400);
      for (const user of [parent, outsider, teen]) {
        const denied = await call('POST', 'guardian-links/' + pendingId + '/decision', user.session.accessToken, { decision: 'accept', consentVersion: 'v1' });
        expect(denied.statusCode).toBe(404);
      }
      const accepted = await call('POST', 'guardian-links/' + pendingId + '/decision', next.session.accessToken, { decision: 'accept', consentVersion: 'v1' });
      expect(accepted.statusCode).toBe(204);
      expect(await guardians.isGuardian(parent.id, teen.id)).toBe(false);
      expect(await guardians.children(parent.id)).toEqual([]);
      expect(await guardians.isGuardian(next.id, teen.id)).toBe(true);
      expect(await guardians.isGuardian(next.id, peer.id)).toBe(false);
      expect(await guardians.isGuardian(outsider.id, teen.id)).toBe(false);
      expect(await guardians.parents(teen.id)).toEqual([{ id: next.id, displayName: 'Person' }]);
      for (const user of [parent, outsider]) {
        await expect(changeParentLock(pool, user.id, teen.id, true, checker)).rejects.toMatchObject({ code: 'guardian_required' });
        await expect(parentLockState(pool, user.id, teen.id, checker)).rejects.toMatchObject({ code: 'guardian_required' });
      }
      expect(await readPreferenceState(pool, teen.id, checker)).not.toHaveProperty('lockedByParent');
      expect((await pool.query('SELECT 1 FROM notification_parent_locks WHERE child_id=$1', [teen.id])).rowCount).toBe(0);
      expect(await changeParentLock(pool, next.id, teen.id, true, checker)).toEqual({ enabled: true, enabledByMe: true });
      await expect(changeParentLock(pool, next.id, peer.id, true, checker)).rejects.toMatchObject({ code: 'guardian_required' });
      for (const user of [parent, next, outsider]) {
        const exported = await call('GET', 'export', user.session.accessToken);
        expect(exported.statusCode).toBe(200);
        expect(exported.json().profile.id).toBe(user.id);
        expect(JSON.stringify(exported.json())).not.toContain(teen.email);
        expect(JSON.stringify(exported.json())).not.toContain(teen.id);
      }
      expect(JSON.stringify(await guardians.overview(next.id))).not.toContain(parent.email);
      expect(await consents(link.id)).toEqual(['GRANTED', 'WITHDRAWN']);
      expect(await consents(pendingId)).toEqual(['GRANTED']);
      expect((await call('POST', 'guardian-links/' + link.id + '/replacement', parent.session.accessToken, { email: outsider.email })).statusCode).toBe(404);
    });

    it('swaps both links with both consent records and keeps the teen signed in', async () => {
      const { teen, parent, link } = await family();
      const next = await person(adultBirthDate);
      const session = await login(teen.email);
      /** The same login and its refresh must keep working, with no waiting state. */
      let refreshToken = session.refreshToken!;
      const stillSignedIn = async () => {
        expect(await sessions.authenticate(session.accessToken)).toMatchObject({ accountId: teen.id });
        const refreshed = await sessions.refresh(refreshToken);
        expect(refreshed).not.toHaveProperty('accountState');
        refreshToken = refreshed.refreshToken!;
      };
      await stillSignedIn();

      const path = `guardian-links/${link.id}/replacement`;
      const asked = await call('POST', path, parent.session.accessToken, { email: next.email });
      expect(asked.statusCode).toBe(201);
      await stillSignedIn();

      const waiting = { id: asked.json().id, email: next.email, expiresAt: asked.json().expiresAt };
      const oldView = await guardians.overview(parent.id);
      expect(oldView.children).toMatchObject([{ id: link.id, replacement: waiting }]);
      expect(oldView.requests).toEqual([]);
      expect((await guardians.overview(teen.id)).guardians).toContainEqual(
        expect.objectContaining({ id: waiting.id, email: next.email, replacesId: link.id }));
      // The new parent sees an ordinary request and learns nothing about the old parent.
      const newView = await guardians.overview(next.id);
      expect(newView.requests).toMatchObject([{ id: waiting.id, child: { email: teen.email } }]);
      expect(JSON.stringify(newView)).not.toContain(parent.email);

      await guardians.answer(next.id, waiting.id, 'accept', 'v1', 'request-swap');
      await stillSignedIn();
      expect([await status(link.id), await status(waiting.id)]).toEqual(['WITHDRAWN', 'ACTIVE']);
      expect(await consents(link.id)).toEqual(['GRANTED', 'WITHDRAWN']);
      expect(await consents(waiting.id)).toEqual(['GRANTED']);
      expect((await pool.query(
        "SELECT guardian_id FROM identity.guardian_consents WHERE link_id=$1 AND action='WITHDRAWN'",
        [link.id])).rows).toEqual([{ guardian_id: parent.id }]);
      expect(await guardians.isGuardian(parent.id, teen.id)).toBe(false);
      expect(await guardians.isGuardian(next.id, teen.id)).toBe(true);
      expect((await guardians.overview(parent.id)).children).toEqual([]);
    });

    it('changes nothing when the new parent declines', async () => {
      const { teen, parent, link, next, handover: asked } = await handover();

      await guardians.answer(next.id, asked.id, 'decline', undefined, 'r');
      expect([await status(link.id), await status(asked.id)]).toEqual(['ACTIVE', 'DECLINED']);
      expect(await consents(link.id)).toEqual(['GRANTED']);
      expect(await guardians.isGuardian(parent.id, teen.id)).toBe(true);
    });

    it('returns the same request when repeated and allows only one open handover', async () => {
      const { teen, parent, link, next, handover: asked } = await handover();

      const again = await call('POST', `guardian-links/${link.id}/replacement`,
        parent.session.accessToken, { email: next.email });
      expect(again.statusCode).toBe(200);
      expect(again.json().id).toBe(asked.id);
      await expect(guardians.replace(parent.id, link.id, newEmail()))
        .rejects.toMatchObject({ status: 409, code: 'LINK_EXISTS' });
      expect((await pool.query('SELECT 1 FROM identity.guardian_links WHERE child_id=$1', [teen.id])).rowCount).toBe(2);

      const both = await family();
      const email = newEmail();
      const results = await Promise.all(
        [1, 2].map(() => guardians.replace(both.parent.id, both.link.id, email)));
      expect(results[0].link.id).toBe(results[1].link.id);
      expect(results.filter(result => result.created)).toHaveLength(1);
    });

    it('lets nobody but the current parent start one', async () => {
      const { teen, parent, link } = await family();
      const second = await person(adultBirthDate);
      const other = await guardians.request(teen.id, second.email);
      await guardians.answer(second.id, other.link.id, 'accept', 'v1', 'r');
      const stranger = await person(adultBirthDate);

      for (const caller of [teen, stranger, second]) {
        const reply = await call('POST', `guardian-links/${link.id}/replacement`,
          caller.session.accessToken, { email: newEmail() });
        expect(reply.statusCode).toBe(404);
        expect(reply.json().code).toBe('LINK_NOT_FOUND');
      }
      await expect(guardians.replace(parent.id, randomUUID(), newEmail()))
        .rejects.toMatchObject({ code: 'LINK_NOT_FOUND' });
      for (const own of [parent.email, teen.email.toUpperCase()]) {
        await expect(guardians.replace(parent.id, link.id, own)).rejects.toMatchObject({ code: 'OWN_EMAIL' });
      }
      await expect(guardians.replace(parent.id, link.id, second.email))
        .rejects.toMatchObject({ code: 'LINK_EXISTS' });
      expect((await pool.query('SELECT 1 FROM identity.guardian_links WHERE child_id=$1', [teen.id])).rowCount).toBe(2);

      // The other parent can neither see the handover nor cancel it.
      const email = newEmail();
      const asked = await guardians.replace(parent.id, link.id, email);
      expect(JSON.stringify(await guardians.overview(second.id))).not.toContain(email);
      for (const caller of [second, stranger]) {
        await expect(guardians.end(caller.id, asked.link.id, 'r')).rejects.toMatchObject({ code: 'LINK_NOT_FOUND' });
      }
      expect(await status(asked.link.id)).toBe('PENDING');
    });

    it('can be cancelled by the teen or by the current parent', async () => {
      const first = await handover();
      await guardians.end(first.teen.id, first.handover.id, 'r');
      expect(await status(first.handover.id)).toBe('CANCELLED');
      await expect(guardians.answer(first.next.id, first.handover.id, 'accept', 'v1', 'r'))
        .rejects.toMatchObject({ code: 'LINK_CLOSED' });

      const again = await guardians.replace(first.parent.id, first.link.id, first.next.email);
      expect(again.created).toBe(true);
      await guardians.end(first.parent.id, again.link.id, 'r');
      await guardians.end(first.parent.id, again.link.id, 'r');
      expect([await status(first.link.id), await status(again.link.id)]).toEqual(['ACTIVE', 'CANCELLED']);
      expect(await consents(again.link.id)).toEqual([]);
    });

    it('works with two links already open, which still blocks a third parent', async () => {
      const { teen, parent, link } = await family();
      const second = await person(adultBirthDate);
      const other = await guardians.request(teen.id, second.email);
      await guardians.answer(second.id, other.link.id, 'accept', 'v1', 'r');
      const next = await person(adultBirthDate);

      const { link: asked } = await guardians.replace(parent.id, link.id, next.email);
      await expect(guardians.request(teen.id, newEmail())).rejects.toMatchObject({ code: 'LINK_LIMIT_REACHED' });
      await guardians.answer(next.id, asked.id, 'accept', 'v1', 'r');
      expect((await guardians.parents(teen.id)).map(item => item.id).sort())
        .toEqual([second.id, next.id].sort());
    });

    it('does not count a waiting handover against the teen\'s second parent', async () => {
      const { teen } = await handover();

      expect((await guardians.request(teen.id, newEmail())).created).toBe(true);
    });

    it('acts as an ordinary request when the old link already ended', async () => {
      const { teen, parent, link, next, handover: asked } = await handover();
      await guardians.end(parent.id, link.id, 'r');
      expect((await guardians.overview(teen.id)).guardians).toEqual(
        [expect.not.objectContaining({ replacesId: expect.anything() })]);
      // The former parent has no say any more.
      await expect(guardians.end(parent.id, asked.id, 'r')).rejects.toMatchObject({ code: 'LINK_NOT_FOUND' });

      await guardians.answer(next.id, asked.id, 'accept', 'v1', 'r');
      expect(await consents(link.id)).toEqual(['GRANTED', 'WITHDRAWN']);
      expect(await guardians.isGuardian(next.id, teen.id)).toBe(true);
    });

    it('swaps once when the new parent accepts twice at once', async () => {
      const { link, next, handover: asked } = await handover();

      await Promise.all([1, 2].map(() => guardians.answer(next.id, asked.id, 'accept', 'v1', 'r')));
      expect(await consents(link.id)).toEqual(['GRANTED', 'WITHDRAWN']);
      expect(await consents(asked.id)).toEqual(['GRANTED']);
    });

    it('hides an overdue handover and refuses one for an adult', async () => {
      const { parent, link, handover: asked } = await handover();
      now += 7 * DAY;
      expect((await guardians.overview(parent.id)).children[0]).not.toHaveProperty('replacement');
      const renewed = await guardians.replace(parent.id, link.id, newEmail());
      expect(renewed.created).toBe(true);
      expect(await status(asked.id)).toBe('EXPIRED');

      now = Date.parse(`${new Date().getUTCFullYear() + 4}-01-01T00:00:00Z`);
      await expect(guardians.replace(parent.id, link.id, newEmail()))
        .rejects.toMatchObject({ status: 409, code: 'LINK_CLOSED' });
    });
  });

  it('reads only the id and display name of known accounts', async () => {
    const adult = await person(adultBirthDate);

    expect(await new PostgresDisplayNames(pool).displayNames([adult.id, randomUUID()]))
      .toEqual([{ id: adult.id, displayName: 'Person' }]);
  });

  it('answers the relationship RPC only for authorized services', async () => {
    const { teen, parent } = await family();
    const certificates = testCertificates();
    const listener = await startEligibility(new EligibilityService(new PostgresEligibilityAccounts(pool)), {
      host: '127.0.0.1',
      port: 0,
      credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
        private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
      }], true),
      allowedClientFingerprint: certificates.groupsFingerprint,
      guardians,
      profiles: new PostgresDisplayNames(pool),
    });
    const Client = grpc.makeClientConstructor(loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.GuardianshipService'] as grpc.ServiceDefinition, 'GuardianshipService');

    /** Ask as one named workload and return the reply or the gRPC error code. */
    async function ask(workload: string, guardianId: string, childId?: string) {
      const client = new Client(`localhost:${listener.port}`, grpc.credentials.createSsl(
        certificates.read('ca.pem'), certificates.read(`${workload}-key.pem`), certificates.read(`${workload}.pem`)));
      try {
        // Without a child, ask for the whole list.
        return await new Promise(resolve => client[childId ? 'CheckGuardian' : 'ListChildren']({ guardianId, childId },
          (error: grpc.ServiceError | null, reply: unknown) => resolve(error ? error.code : reply)));
      } finally {
        client.close();
      }
    }

    try {
      expect(await ask('groups', parent.id, teen.id)).toEqual({ active: true });
      expect(await ask('groups', teen.id, parent.id)).toEqual({ active: false });
      expect(await ask('groups', parent.id)).toEqual({ children: [{ id: teen.id, displayName: 'Person' }] });
      expect(await ask('groups', teen.id)).toEqual({});
      expect(await ask('other', parent.id)).toBe(grpc.status.PERMISSION_DENIED);
      expect(await ask('groups', 'not-an-id', teen.id)).toBe(grpc.status.INVALID_ARGUMENT);
      expect(await ask('other', parent.id, teen.id)).toBe(grpc.status.PERMISSION_DENIED);

      await pool.query('INSERT INTO identity.teachers(account_id,granted_by) VALUES($1,$2)', [
        parent.id,
        randomUUID(),
      ]);
      const ProfileClient = grpc.makeClientConstructor(loadSync('docs v2/internal.proto')[
        'circleup.internal.v1.ProfileService'] as grpc.ServiceDefinition, 'ProfileService');

      /** Ask CheckTeacher as one named workload and return the reply or gRPC error code. */
      async function askTeacher(workload: string, userId: string) {
        const client = new ProfileClient(`localhost:${listener.port}`, grpc.credentials.createSsl(
          certificates.read('ca.pem'), certificates.read(`${workload}-key.pem`), certificates.read(`${workload}.pem`)));
        try {
          return await new Promise(resolve => client.CheckTeacher({ userId },
            (error: grpc.ServiceError | null, reply: unknown) => resolve(error ? error.code : reply)));
        } finally {
          client.close();
        }
      }

      expect(await askTeacher('groups', parent.id)).toEqual({ teacher: true });
      expect(await askTeacher('groups', teen.id)).toEqual({ teacher: false });
      expect(await askTeacher('other', parent.id)).toBe(grpc.status.PERMISSION_DENIED);
      expect(await askTeacher('groups', 'not-an-id')).toBe(grpc.status.INVALID_ARGUMENT);
    } finally {
      listener.server.forceShutdown();
      rmSync(certificates.directory, { recursive: true, force: true });
    }
  }, 60_000);
});
