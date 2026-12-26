import Fastify from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { register } from '../services/events/src/routes.js';
import { PollRepository, type Poll } from '../services/events/src/polls.js';

vi.mock('../packages/member-auth/requests.js', () => ({
  memberMode: () => false,
  installMembers: vi.fn(),
  memberFor: vi.fn(() => ({ userId: '00000000-0000-4000-8000-000000000001' })),
}));

const group = '00000000-0000-4000-8000-000000000002';
const pollId = '00000000-0000-4000-8000-000000000003';
const optionId = '00000000-0000-4000-8000-000000000004';
const key = 'poll-route-test-key-123';
const body = { question: ' Where? ', options: [' Park ', 'Cafe'], closesAt: '2099-01-01T00:00:00.000Z' };
const result: Poll = {
  id: pollId, question: 'Where?', closesAt: body.closesAt, createdAt: '2026-12-23T00:00:00.000Z',
  state: 'open', options: [{ id: optionId, label: 'Park', votes: 0 }, { id: group, label: 'Cafe', votes: 0 }],
  totalVotes: 0, myOptionId: null,
};

describe('poll HTTP validation and membership (synthetic identity and storage)', () => {
  let app: ReturnType<typeof Fastify>;
  let membership: ReturnType<typeof vi.fn>;
  let create: MockInstance<PollRepository['create']>;
  let vote: MockInstance<PollRepository['vote']>;
  let get: MockInstance<PollRepository['get']>;
  let list: MockInstance<PollRepository['list']>;
  beforeEach(async () => {
    membership = vi.fn().mockResolvedValue({ active: true, groupFeaturesAvailable: true, role: 'member' });
    create = vi.spyOn(PollRepository.prototype, 'create').mockResolvedValue(result);
    vote = vi.spyOn(PollRepository.prototype, 'vote').mockResolvedValue(result);
    get = vi.spyOn(PollRepository.prototype, 'get').mockResolvedValue(result);
    list = vi.spyOn(PollRepository.prototype, 'list').mockResolvedValue({ items: [result] });
    app = Fastify();
    register(app, {} as Pool, { ready: async () => {}, membership });
    await app.ready();
  });
  afterEach(async () => { await app.close(); vi.restoreAllMocks(); });

  function post(payload: object = body, headers: Record<string, string> = { 'idempotency-key': key }) {
    return app.inject({ method: 'POST', url: '/v1/groups/' + group + '/polls', payload, headers });
  }
  function put(payload: object = { optionId }) {
    return app.inject({ method: 'PUT', url: '/v1/groups/' + group + '/polls/' + pollId + '/vote',
      payload, headers: { 'idempotency-key': key } });
  }

  it('normalizes labels and takes the actor from authentication', async () => {
    expect((await post()).statusCode).toBe(201);
    expect(create).toHaveBeenCalledWith(group, '00000000-0000-4000-8000-000000000001', key,
      { ...body, question: 'Where?', options: ['Park', 'Cafe'] });
    expect((await put()).statusCode).toBe(200);
    expect(vote).toHaveBeenCalledWith(group, pollId, '00000000-0000-4000-8000-000000000001', key, optionId);
    expect((await app.inject('/v1/groups/' + group + '/polls?limit=2')).statusCode).toBe(200);
    expect(list).toHaveBeenCalledWith(group, '00000000-0000-4000-8000-000000000001', 2, undefined, false);
    expect((await app.inject('/v1/groups/' + group + '/polls/' + pollId)).statusCode).toBe(200);
    expect(get).toHaveBeenCalledWith(group, pollId, '00000000-0000-4000-8000-000000000001', false);
  });

  it.each([
    { ...body, question: ' ' }, { ...body, question: 'a\0b' },
    { ...body, options: ['Park', 'ＰＡＲＫ'] }, { ...body, options: ['one'] },
    { ...body, options: ['one', ' '] }, { ...body, options: ['one', 'x\0y'] },
    { ...body, closesAt: '2027-02-30T00:00:00.000Z' },
    { ...body, closesAt: '2027-01-01T00:00:00.0001Z' },
    { ...body, closesAt: '2027-01-01T00:00:00+05:30' },
    { ...body, closesAt: '0000-01-01T00:00:00.000Z' }, { ...body, userId: group },
  ])('rejects invalid create input %#', async payload => {
    expect((await post(payload)).statusCode).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects invalid keys, options, IDs and query parameters', async () => {
    expect((await post(body, {})).statusCode).toBe(400);
    expect((await post(body, { 'idempotency-key': 'short' })).statusCode).toBe(400);
    expect((await put({ optionId: 'bad' })).statusCode).toBe(400);
    expect((await put({ optionId, userId: group })).statusCode).toBe(400);
    expect((await app.inject('/v1/groups/' + group + '/polls/bad')).statusCode).toBe(400);
    expect((await app.inject('/v1/groups/' + group + '/polls?limit=101')).statusCode).toBe(400);
    expect((await app.inject('/v1/groups/' + group + '/polls?extra=1')).statusCode).toBe(400);
    expect(vote).not.toHaveBeenCalled();
  });

  it('rechecks group feature availability and membership on every route', async () => {
    membership.mockResolvedValue({ active: true, groupFeaturesAvailable: false, role: 'member' });
    expect((await post()).statusCode).toBe(403);
    expect((await put()).statusCode).toBe(403);
    expect((await app.inject('/v1/groups/' + group + '/polls')).statusCode).toBe(200);
    expect((await app.inject('/v1/groups/' + group + '/polls/' + pollId)).statusCode).toBe(200);
    expect(create).not.toHaveBeenCalled();
    expect(vote).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledWith(group, '00000000-0000-4000-8000-000000000001', 25, undefined, true);
    expect(get).toHaveBeenCalledWith(group, pollId, '00000000-0000-4000-8000-000000000001', true);
    membership.mockResolvedValue({ active: false, groupFeaturesAvailable: false, role: 'member' });
    expect((await app.inject('/v1/groups/' + group + '/polls')).statusCode).toBe(403);
    expect((await app.inject('/v1/groups/' + group + '/polls/' + pollId)).statusCode).toBe(403);
  });

  it('fails closed when Groups is unavailable and maps safe poll errors', async () => {
    membership.mockRejectedValueOnce(Error('private dependency detail'));
    const denied = await post();
    expect(denied.statusCode).toBe(503);
    expect(denied.body).not.toContain('private dependency detail');
    vote.mockRejectedValueOnce(Error('poll_expired'));
    expect((await put()).json().code).toBe('POLL_EXPIRED');
    get.mockRejectedValueOnce(Error('poll_not_found'));
    expect((await app.inject('/v1/groups/' + group + '/polls/' + pollId)).statusCode).toBe(404);
  });
});
