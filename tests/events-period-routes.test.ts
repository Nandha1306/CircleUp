import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { register } from '../services/events/src/routes.js';
import { EventRepository } from '../services/events/src/repository.js';

const actor = vi.hoisted(() => ({ userId: '00000000-0000-4000-8000-000000000001' }));
vi.mock('../packages/member-auth/requests.js', () => ({
  memberMode: () => false,
  installMembers: vi.fn(),
  memberFor: vi.fn(() => ({ userId: actor.userId })),
}));

const groupId = '00000000-0000-4000-8000-000000000002';

describe('Events period query', () => {
  let app: FastifyInstance;
  let membership: { ready: () => Promise<void>; membership: ReturnType<typeof vi.fn> };
  let list: MockInstance<EventRepository['list']>;

  beforeEach(async () => {
    membership = {
      ready: async () => {},
      membership: vi.fn().mockResolvedValue({ active: true, groupFeaturesAvailable: true, role: 'member' }),
    };
    list = vi.spyOn(EventRepository.prototype, 'list').mockResolvedValue({ items: [] });
    app = Fastify();
    register(app, {} as Pool, membership);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it('defaults to upcoming and forwards a selected period with its cursor', async () => {
    expect((await app.inject(`/v1/groups/${groupId}/events`)).statusCode).toBe(200);
    expect(list).toHaveBeenLastCalledWith(groupId, 25, undefined, 'upcoming');

    expect((await app.inject(`/v1/groups/${groupId}/events?limit=3&period=past&cursor=opaque`)).statusCode).toBe(200);
    expect(list).toHaveBeenLastCalledWith(groupId, 3, 'opaque', 'past');
  });

  it.each(['future', '', 'PAST'])('rejects unsupported event period %j', async period => {
    const response = await app.inject(`/v1/groups/${groupId}/events?period=${period}`);
    expect(response.statusCode).toBe(400);
    expect(list).not.toHaveBeenCalled();
  });
});
