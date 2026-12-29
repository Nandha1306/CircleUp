import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { register } from '../services/events/src/routes.js';
import { EventRepository, type Event } from '../services/events/src/repository.js';

const actor = vi.hoisted(() => ({ userId: '00000000-0000-4000-8000-000000000001' }));

vi.mock('../packages/member-auth/requests.js', () => ({
  memberMode: () => false,
  installMembers: vi.fn(),
  memberFor: vi.fn(() => ({ userId: actor.userId })),
}));

const groupId = '00000000-0000-4000-8000-000000000002';
const eventId = '00000000-0000-4000-8000-000000000003';
const key = 'event-call-route-test-key';
const event = {
  id: eventId,
  organizerId: actor.userId,
  details: { title: 'Picnic', place: 'Park', startsAt: '2027-01-16T06:30:00Z', timeZone: 'Asia/Kolkata' },
  version: 1,
  rsvpCounts: { yes: 0, no: 0, maybe: 0 },
} satisfies Event;

describe('Events event-call route', () => {
  let app: FastifyInstance;
  let membership: { ready: () => Promise<void>; membership: ReturnType<typeof vi.fn> };
  let calls: { start: ReturnType<typeof vi.fn> };
  let getEvent: MockInstance<EventRepository['get']>;

  /** Register the real routes with only their private dependencies stubbed. */
  async function open(callsPeer: { start: ReturnType<typeof vi.fn> } | undefined) {
    app = Fastify();
    register(app, {} as Pool, membership, callsPeer);
    await app.ready();
  }

  beforeEach(async () => {
    membership = {
      ready: async () => {},
      membership: vi.fn().mockResolvedValue({ active: true, groupFeaturesAvailable: true, role: 'member' }),
    };
    calls = { start: vi.fn().mockResolvedValue({ callId: '00000000-0000-4000-8000-000000000004', expiresAt: '2027-01-16T07:00:00.000Z' }) };
    getEvent = vi.spyOn(EventRepository.prototype, 'get').mockResolvedValue(event);
    await open(calls);
  });

  afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
  });

  /** Submit one authenticated request with a fresh key unless a case overrides it. */
  function inject(
    headers: Record<string, string> = { 'idempotency-key': key },
    payload: Record<string, unknown> = { mode: 'audio' },
  ) {
    return app.inject({ method: 'POST', url: `/v1/groups/${groupId}/events/${eventId}/call`, headers, payload });
  }

  it('checks the event and forwards the signed-in actor', async () => {
    const response = await inject();

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ callId: '00000000-0000-4000-8000-000000000004', expiresAt: '2027-01-16T07:00:00.000Z' });
    expect(getEvent).toHaveBeenCalledWith(groupId, eventId);
    expect(calls.start).toHaveBeenCalledWith({ groupId, eventId, actorId: actor.userId, idempotencyKey: key, video: false });
  });

  it('lists RSVP identities only after checking current group membership', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ userId: actor.userId, choice: 'yes' }] });
    await app.close();
    app = Fastify();
    register(app, { query } as unknown as Pool, membership, calls);

    const response = await app.inject(`/v1/groups/${groupId}/events/${eventId}/rsvps`);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ items: [{ userId: actor.userId, choice: 'yes' }] });
    expect(getEvent).toHaveBeenCalledWith(groupId, eventId);

    membership.membership.mockResolvedValue({ active: false, role: 'member' });
    expect((await app.inject(`/v1/groups/${groupId}/events/${eventId}/rsvps`)).statusCode).toBe(403);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reports disabled event policy as data while still refusing nonmembers', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ enabled: false }] });
    await app.close();
    app = Fastify();
    register(app, { query } as unknown as Pool, membership, calls);
    const path = `/v1/groups/${groupId}/events/availability`;

    expect((await app.inject(path)).json()).toEqual({ enabled: false });
    query.mockResolvedValue({ rows: [{ enabled: true }] });
    expect((await app.inject(path)).json()).toEqual({ enabled: true });
    membership.membership.mockResolvedValue({ active: false, role: 'member' });
    expect((await app.inject(path)).statusCode).toBe(403);
  });

  it('denies a member who is no longer active', async () => {
    membership.membership.mockResolvedValue({ active: false, groupFeaturesAvailable: true, role: 'member' });

    expect((await inject()).statusCode).toBe(403);
    expect(getEvent).not.toHaveBeenCalled();
  });

  it('refuses an event that belongs to another group', async () => {
    getEvent.mockRejectedValue(new Error('not_found'));

    expect((await inject()).statusCode).toBe(404);
    expect(calls.start).not.toHaveBeenCalled();
  });

  it('refuses to start a call for a cancelled event', async () => {
    getEvent.mockResolvedValue({ ...event, version: 2, cancelledAt: '2027-01-15T00:00:00.000Z' });

    const response = await inject();

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('EVENT_CANCELLED');
    expect(calls.start).not.toHaveBeenCalled();
  });

  it.each([
    ['missing key', {}, { mode: 'audio' }],
    ['short key', { 'idempotency-key': 'short' }, { mode: 'audio' }],
    ['bad mode', { 'idempotency-key': key }, { mode: 'screen' }],
    ['extra field', { 'idempotency-key': key }, { mode: 'audio', enabled: true }],
  ])('rejects %s before reading or starting a call', async (_name, headers, payload) => {
    expect((await inject(headers, payload)).statusCode).toBe(400);
    expect(getEvent).not.toHaveBeenCalled();
    expect(calls.start).not.toHaveBeenCalled();
  });

  it('returns 503 when Calls is not configured', async () => {
    await app.close();
    await open(undefined);

    expect((await inject()).statusCode).toBe(503);
    expect(getEvent).toHaveBeenCalled();
  });

  it.each([
    ['call_already_active', 409, 'CALL_ALREADY_ACTIVE'],
    ['idempotency_conflict', 409, 'IDEMPOTENCY_CONFLICT'],
    ['calls_unavailable', 503, 'DEPENDENCY_UNAVAILABLE'],
  ])('maps Calls error %s', async (error, status, code) => {
    calls.start.mockRejectedValue(new Error(error));

    const response = await inject();

    expect(response.statusCode).toBe(status);
    expect(response.json().code).toBe(code);
  });
});
