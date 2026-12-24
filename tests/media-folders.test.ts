import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import type { ReservationStore } from '../services/media/src/reservations.js';
import type { PolicyStore } from '../services/media/src/policies.js';
import type { FolderStore } from '../services/media/src/folders.js';

afterEach(() => vi.unstubAllEnvs());

describe('Media folder HTTP contract', () => {
  it('allows a current owner to create, trims the name, and denies a member write', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    let role: 'owner' | 'member' = 'owner';

    const mutate = vi
      .fn()
      .mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001', name: 'Trips' });

    const folders = {
      mutate,
      list: vi.fn().mockResolvedValue({ items: [] }),
    } as unknown as FolderStore;

    const group = '00000000-0000-4000-8000-000000000003';

    const access = {
      authenticate: async () => '00000000-0000-4000-8000-000000000002',
      membership: async () => ({ active: true, role, groupFeaturesAvailable: true, region: 'IN' }),
      authorizeAdmin: async () => {},
    };

    const app = createService('media', app =>
      register(app, {
        store: {} as ReservationStore,
        policies: {} as PolicyStore,
        folders,
        access,
      }),
    );

    const headers = { authorization: 'Bearer test', 'idempotency-key': 'media-folder-test-key-01' };

    try {
      const created = await app.inject({
        method: 'POST',
        url: `/v1/groups/${group}/folders`,
        headers,
        payload: { name: '  Trips  ' },
      });

      expect(created.statusCode).toBe(201);

      expect(mutate).toHaveBeenCalledWith(
        expect.any(String),
        group,
        null,
        'create',
        { name: 'Trips' },
        headers['idempotency-key'],
        'owner',
        { region: 'IN' },
        expect.any(String),
      );

      role = 'member';

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/v1/groups/${group}/folders`,
            headers,
            payload: { name: 'Nope' },
          })
        ).statusCode,
      ).toBe(403);

      expect(mutate).toHaveBeenCalledTimes(1);

      expect(
        (await app.inject({ url: `/v1/groups/${group}/folders?unexpected=1`, headers })).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('rechecks membership before replaying a folder mutation', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    let active = true;
    const mutate = vi.fn().mockResolvedValue(undefined);
    const group = '00000000-0000-4000-8000-000000000003';

    const access = {
      authenticate: async () => '00000000-0000-4000-8000-000000000002',
      membership: async () => ({
        active,
        role: 'owner' as const,
        groupFeaturesAvailable: true,
        region: 'IN',
      }),
      authorizeAdmin: async () => {},
    };

    const app = createService('media', app =>
      register(app, {
        store: {} as ReservationStore,
        policies: {} as PolicyStore,
        folders: { mutate } as unknown as FolderStore,
        access,
      }),
    );

    const request = {
      method: 'DELETE' as const,
      url: `/v1/groups/${group}/folders/00000000-0000-4000-8000-000000000004`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'media-folder-test-key-02' },
    };

    try {
      expect((await app.inject(request)).statusCode).toBe(204);
      active = false;
      expect((await app.inject(request)).statusCode).toBe(404);
      expect(mutate).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
