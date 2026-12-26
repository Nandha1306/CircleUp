import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import { SessionStatusClient } from '../packages/member-auth/session-status.js';
import { memberAccess } from '../services/media/src/member-access.js';
import { MediaError } from '../services/media/src/errors.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import type { MediaAccess } from '../services/media/src/access.js';
import type { ReservationStore } from '../services/media/src/reservations.js';
import type { PolicyStore } from '../services/media/src/policies.js';
import type { DeletionStore } from '../services/media/src/deletions.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Photo deletion HTTP authorization', () => {
  it('checks current membership on every retry, including when media is disabled', async () => {
    vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const group = randomUUID(), photo = randomUUID(), user = randomUUID();
    const authenticate = vi.fn().mockResolvedValue(user);
    const membership = vi.fn().mockResolvedValue({ active: true, role: 'owner', region: 'IN', groupFeaturesAvailable: false });
    const remove = vi.fn().mockResolvedValue(undefined);
    const access = { authenticate, membership } as unknown as MediaAccess;
    const app = createService('media', app => register(app, {
      store: {} as ReservationStore, policies: {} as PolicyStore, access,
      deletions: { delete: remove } as unknown as DeletionStore,
    }));
    const url = `/v1/groups/${group}/photos/${photo}`;
    const headers = { authorization: 'Bearer test', 'idempotency-key': randomUUID() };
    try {
      expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(204);
      expect(remove).toHaveBeenCalledWith(user, group, photo, headers['idempotency-key'], 'owner', expect.any(String));
      membership.mockResolvedValue({ active: false, role: 'owner', region: 'IN', groupFeaturesAvailable: true });
      expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(404);
      expect(remove).toHaveBeenCalledTimes(1);
      membership.mockResolvedValue({ active: true, role: 'member', region: 'IN', groupFeaturesAvailable: true });
      expect((await app.inject({ method: 'DELETE', url, headers: { ...headers, 'idempotency-key': 'short' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'DELETE', url: url + '?role=owner', headers })).statusCode).toBe(400);
      expect((await app.inject({ method: 'DELETE', url, headers, payload: { role: 'owner' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'DELETE', url: '/v1/groups/bad/photos/bad', headers })).statusCode).toBe(400);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
});

describe('Admin removal of a reported photo', () => {
  it('needs a global reports grant on a real admin token', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
    const directory = await mkdtemp(join(tmpdir(), 'circleup-admin-remove-'));
    const keyFile = join(directory, 'public.pem');
    await writeFile(keyFile, await exportSPKI(publicKey));

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', keyFile);
    vi.stubEnv('MEMBER_JWT_ISSUER', 'issuer');
    vi.stubEnv('MEMBER_JWT_AUDIENCE', 'audience');
    vi.stubEnv('MEMBER_JWT_KEY_ID', 'key-1');
    vi.spyOn(SessionStatusClient, 'configured').mockReturnValue({
      ready: async () => {},
      check: async () => {},
      close: () => {},
    } as unknown as SessionStatusClient);

    const user = randomUUID();

    /** Sign a token as Identity would: a member token, or an admin token with one grant. */
    const token = (domain?: string) =>
      new SignJWT({
        sid: randomUUID(),
        email: 'someone@example.test',
        email_verified: true,
        ...(domain ? { amr: ['otp', 'totp'], grants: [{ domain, type: 'global' }] } : {}),
      })
        .setProtectedHeader({ alg: 'ES256', typ: domain ? 'admin+jwt' : 'at+jwt', kid: 'key-1' })
        .setSubject(user)
        .setIssuer('issuer')
        .setAudience(domain ? 'audience:admin' : 'audience')
        .setIssuedAt()
        .setExpirationTime('4m')
        .setJti(randomUUID())
        .sign(privateKey);

    const removeByAdmin = vi.fn().mockResolvedValue(undefined);
    const app = createService('media', app =>
      register(app, {
        store: {} as ReservationStore,
        policies: {} as PolicyStore,
        access: memberAccess({ membership: vi.fn() }),
        deletions: { removeByAdmin } as unknown as DeletionStore,
      }),
    );

    const photo = randomUUID();
    const url = `/v1/admin/photos/${photo}/remove`;
    const key = randomUUID();
    const headers = async (domain?: string) => ({
      authorization: 'Bearer ' + (await token(domain)),
      'idempotency-key': key,
    });

    try {
      const admin = await headers('reports');
      const post = async (path: string, sent: Record<string, string>, payload?: object) =>
        (await app.inject({ method: 'POST', url: path, headers: sent, payload })).statusCode;

      expect(await post(url, admin)).toBe(204);
      expect(removeByAdmin).toHaveBeenCalledWith(user, photo, key, expect.any(String));

      // A member token is not an admin token, and another permission is not enough.
      expect(await post(url, await headers())).toBe(403);
      expect(await post(url, await headers('media'))).toBe(403);
      expect(await post(url, { 'idempotency-key': key })).toBe(401);

      expect(await post('/v1/admin/photos/bad/remove', admin)).toBe(400);
      expect(await post(url + '?force=1', admin)).toBe(400);
      expect(await post(url, admin, { reason: 'x' })).toBe(400);
      expect(await post(url, { authorization: admin.authorization })).toBe(400);
      expect(removeByAdmin).toHaveBeenCalledTimes(1);

      removeByAdmin.mockRejectedValueOnce(
        new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable'),
      );
      expect(await post(url, admin)).toBe(404);
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses everyone when a setup has no reports check', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');

    const removeByAdmin = vi.fn();
    const app = createService('media', app =>
      register(app, {
        store: {} as ReservationStore,
        policies: {} as PolicyStore,
        access: { authenticate: async () => randomUUID() } as unknown as MediaAccess,
        deletions: { removeByAdmin } as unknown as DeletionStore,
      }),
    );

    try {
      const response = await app.inject({
        method: 'POST',
        url: `/v1/admin/photos/${randomUUID()}/remove`,
        headers: { 'idempotency-key': randomUUID() },
      });

      expect(response.statusCode).toBe(403);
      expect(removeByAdmin).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
