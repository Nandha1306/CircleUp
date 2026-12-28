import Fastify from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { register } from '../services/events/src/routes.js';
import { EventRepository } from '../services/events/src/repository.js';

vi.mock('../packages/member-auth/requests.js', () => ({
  memberMode: () => false,
  installMembers: vi.fn(), memberFor: vi.fn(() => ({ userId: '00000000-0000-4000-8000-000000000001' })),
}));
const group = '00000000-0000-4000-8000-000000000002';
const sourcePollId = '00000000-0000-4000-8000-000000000003';
const body = { title: 'Edited title', place: 'Library', startsAt: '2028-02-29T12:00:00Z', timeZone: 'UTC', sourcePollId };

describe('winner event HTTP authorization and errors', () => {
  let app: ReturnType<typeof Fastify>;
  let membership: ReturnType<typeof vi.fn>;
  let create: MockInstance<EventRepository['create']>;
  beforeEach(async () => {
    membership = vi.fn().mockResolvedValue({ active: true, groupFeaturesAvailable: true, role: 'member' });
    create = vi.spyOn(EventRepository.prototype, 'create').mockResolvedValue({
      id: 'event', organizerId: 'user', details: body, version: 1, rsvpCounts: { yes: 0, no: 0, maybe: 0 },
    });
    app = Fastify();
    register(app, {} as Pool, { ready: async () => {}, membership });
    await app.ready();
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });
  const post = (payload: object = body) => app.inject({
    method: 'POST', url: '/v1/groups/' + group + '/events', payload,
    headers: { 'idempotency-key': 'event-create-key-123' },
  });

  it('checks membership again before replay and rejects malformed source IDs', async () => {
    expect((await post()).statusCode).toBe(201);
    membership.mockResolvedValue({ active: false, groupFeaturesAvailable: true, role: 'member' });
    expect((await post()).statusCode).toBe(403);
    expect(create).toHaveBeenCalledTimes(1);
    membership.mockResolvedValue({ active: true, groupFeaturesAvailable: true, role: 'member' });
    for (const source of ['bad', sourcePollId + '\0', 'urn:uuid:' + sourcePollId, null]) {
      expect((await post({ ...body, sourcePollId: source })).statusCode).toBe(400);
    }
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('maps poll errors without exposing internal details', async () => {
    for (const [error, status, code] of [
      ['poll_not_found', 404, 'POLL_NOT_FOUND'],
      ['poll_winner_required', 409, 'POLL_WINNER_REQUIRED'],
      ['poll_event_exists', 409, 'POLL_EVENT_EXISTS'],
    ] as const) {
      create.mockRejectedValueOnce(Error(error));
      const reply = await post();
      expect(reply.statusCode).toBe(status);
      expect(reply.json().code).toBe(code);
    }
    create.mockRejectedValueOnce(Error('private database details'));
    const reply = await post();
    expect(reply.statusCode).toBe(503);
    expect(reply.body).not.toContain('private database details');
  });
});
