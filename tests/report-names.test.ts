import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';
import { AdminUsers } from '../services/identity/src/admin-users.js';
import { reportGroupNames } from '../services/groups/src/admin-groups.js';

const actor = (grants: AdminActor['grants']): AdminActor => ({
  userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 60_000, grants,
});

it('allows report readers to resolve only a bounded batch of public names', async () => {
  const id = randomUUID();
  const query = vi.fn().mockResolvedValue({ rows: [{ id, displayName: 'Pavi' }] });
  const pool = { query } as unknown as Pool;
  const admin = actor([{ domain: 'reports', type: 'global' }]);

  expect(await new AdminUsers(pool).reportNames(admin, { ids: [id] }))
    .toEqual({ items: [{ id, displayName: 'Pavi' }] });
  expect(query.mock.calls[0][1]).toEqual([[id]]);
  query.mockResolvedValue({ rows: [{ id, name: 'Weekend crew' }] });
  expect(await reportGroupNames(pool, admin, { ids: [id] }))
    .toEqual({ items: [{ id, name: 'Weekend crew' }] });

  for (const lookup of [
    (body: unknown) => new AdminUsers(pool).reportNames(admin, body),
    (body: unknown) => reportGroupNames(pool, admin, body),
  ]) {
    for (const body of [{ ids: ['wrong'] }, { ids: Array(101).fill(id) }, { ids: [id], extra: true }]) {
      expect(await lookup(body).catch(error => error.status ?? error.statusCode)).toBe(400);
    }
  }
});

it('refuses names to callers without the global reports grant', async () => {
  const query = vi.fn();
  const pool = { query } as unknown as Pool;
  const admin = actor([{ domain: 'reports', type: 'region', id: 'IN' }]);

  await expect(new AdminUsers(pool).reportNames(admin, { ids: [randomUUID()] }))
    .rejects.toMatchObject({ status: 403 });
  await expect(reportGroupNames(pool, admin, { ids: [randomUUID()] }))
    .rejects.toMatchObject({ statusCode: 403 });
  expect(query).not.toHaveBeenCalled();
});
