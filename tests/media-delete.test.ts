import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import type { MediaAccess } from '../services/media/src/access.js';
import type { ReservationStore } from '../services/media/src/reservations.js';
import type { PolicyStore } from '../services/media/src/policies.js';
import type { DeletionStore } from '../services/media/src/deletions.js';

afterEach(() => vi.unstubAllEnvs());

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
