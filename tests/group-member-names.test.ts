import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/groups/src/routes.js';

const { query, names } = vi.hoisted(() => ({ query: vi.fn(), names: vi.fn() }));

vi.mock('../services/groups/src/db.js', () => ({ getPool: () => ({ query }), policy: async () => ({}) }));
vi.mock('../services/groups/src/eligibility.js', () => ({
  identityClients: () => ({ eligible: vi.fn(), children: vi.fn(), names }),
}));

const owner = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const rows = [
  { userId: owner, role: 'owner', displayName: owner },
  { userId: member, role: 'member', displayName: member },
];

/** Call the real member list route as demo user 1. */
async function members() {
  const app = createService('groups', register);
  try {
    return await app.inject({
      method: 'GET',
      url: '/v1/groups/860c632c-b062-4875-bd5a-57bd75f15ea9/members',
      headers: { authorization: 'Bearer local-1' },
    });
  } finally {
    await app.close();
  }
}

describe('member names in the member list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    query.mockResolvedValue({ rows });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('returns the names Identity knows and keeps the id for the others', async () => {
    names.mockResolvedValue([{ id: owner, displayName: 'Nandha' }]);

    const response = await members();

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([{ ...rows[0], displayName: 'Nandha' }, rows[1]]);
    expect(names).toHaveBeenCalledWith([owner, member]);
  });

  it('still loads the list when Identity fails', async () => {
    names.mockRejectedValue(new Error('offline'));

    const response = await members();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: rows });
  });

  it('answers 404 to a non-member without asking Identity', async () => {
    query.mockResolvedValue({ rows: [] });

    expect((await members()).statusCode).toBe(404);
    expect(names).not.toHaveBeenCalled();
  });
});
