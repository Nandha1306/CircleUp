import { describe, expect, it, vi } from 'vitest';
import {
  buildPollInput, canVote, createPollApi, draftFrom, emptyDraft, pollHeadline, mergePolls, pollError, PollRequestError,
  pollStatus, type Poll,
} from '../packages/polls-ui/model';

const poll: Poll = {
  id: 'poll', question: 'Where?', createdAt: '2030-01-01T00:00:00.000Z',
  closesAt: '2030-02-01T00:00:00.000Z', state: 'open',
  options: [{ id: 'a', label: 'Park', votes: 1 }, { id: 'b', label: 'Cafe', votes: 1 }],
  totalVotes: 2, myOptionId: 'a',
};

describe('poll screen model', () => {
  it('validates trimmed inputs, normalized duplicates, real local dates and future deadlines', () => {
    const draft = { ...emptyDraft(), question: ' Where? ', options: [' Park ', ' Cafe '], date: '2030-02-01', time: '12:30' };
    const input = buildPollInput(draft, 0);
    expect(input).toMatchObject({ question: 'Where?', options: ['Park', 'Cafe'] });
    expect(new Date(input.closesAt).getHours()).toBe(12);
    expect(() => buildPollInput({ ...draft, options: ['Ａ', 'a'] }, 0)).toThrow('different');
    expect(() => buildPollInput({ ...draft, date: '2030-02-30' }, 0)).toThrow('valid');
    expect(() => buildPollInput({ ...draft, time: '25:00' }, 0)).toThrow('valid');
    expect(() => buildPollInput(draft, Date.parse(input.closesAt))).toThrow('future');
    expect(() => buildPollInput({ ...draft, options: ['a'] }, 0)).toThrow();
    expect(() => buildPollInput({ ...draft, question: '  ' }, 0)).toThrow();
  });

  it('keeps expiration separate from final winner, tie and no votes', () => {
    expect(canVote(poll, 0)).toBe(true);
    expect(canVote(poll, Date.parse(poll.closesAt))).toBe(false);
    expect(pollStatus(poll, Date.parse(poll.closesAt))).toBe('Waiting for final results');
    expect(pollStatus({ ...poll, state: 'closed', result: 'winner', winnerOptionId: 'b' })).toBe('Winner · Cafe');
    expect(pollStatus({ ...poll, state: 'closed', result: 'tie', tiedOptionIds: ['a', 'b'] })).toBe('Tie · Park, Cafe');
    expect(pollStatus({ ...poll, state: 'closed', result: 'no_votes', totalVotes: 0 })).toBe('No votes');
    expect(canVote({ ...poll, state: 'closed' }, 0)).toBe(false);
  });

  it('words a result and refills New poll from an earlier one', () => {
    const closed: Poll = { ...poll, state: 'closed', result: 'winner', winnerOptionId: 'b' };
    expect(pollHeadline(closed)).toBe('Cafe wins');
    expect(pollHeadline(closed, 'won')).toBe('Cafe won');
    expect(pollHeadline({ ...closed, result: 'tie' })).toBe('It’s a tie');
    expect(pollHeadline({ ...closed, result: 'no_votes' })).toBe('Nobody voted');
    expect(pollHeadline(poll)).toBeUndefined();
    expect(draftFrom(closed)).toEqual({ question: 'Where?', options: ['Park', 'Cafe'], date: '', time: '' });
  });

  it('deduplicates pages and replaces existing entries with fresh data', () => {
    expect(mergePolls([poll], [{ ...poll, totalVotes: 3 }, { ...poll, id: 'second' }]))
      .toEqual([{ ...poll, totalVotes: 3 }, { ...poll, id: 'second' }]);
  });

  it('uses current credentials, encoded paths and idempotency keys without leaking error bodies', async () => {
    const access = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    const send = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(poll)))
      .mockResolvedValueOnce(new Response('private server error', { status: 403 }));
    const api = createPollApi({
      origin: 'https://example.test', groupId: 'group/id',
      session: { identity: undefined, access }, fetch: send,
    });
    await api.vote('poll/id', 'a', 'stable-request-key');
    expect(send.mock.calls[0][0]).toBe('https://example.test/v1/groups/group%2Fid/polls/poll%2Fid/vote');
    expect(send.mock.calls[0][1]).toMatchObject({
      method: 'PUT', headers: { Authorization: 'Bearer first', 'Idempotency-Key': 'stable-request-key' },
    });
    await expect(api.close('poll', 'close-request-key')).rejects.toMatchObject({ status: 403 });
    expect(send.mock.calls[1][1].headers.Authorization).toBe('Bearer second');
    expect(pollError(new PollRequestError(403), true)).toContain('creator');
    expect(pollError(new PollRequestError(501), true)).toContain('unavailable');
    expect(pollError(new Error('secret'))).not.toContain('secret');
  });

  it('does not send after cancellation during token access', async () => {
    const controller = new AbortController();
    const send = vi.fn();
    const api = createPollApi({
      origin: '', groupId: 'group', fetch: send,
      session: { identity: undefined, access: async () => { controller.abort(); return 'token'; } },
    });
    await expect(api.list(undefined, controller.signal)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([401, 403])('clears credential failures with status %i without sending or exposing details', async status => {
    const send = vi.fn();
    const api = createPollApi({
      origin: '', groupId: 'group', fetch: send,
      session: {
        identity: undefined,
        access: async () => { throw Object.assign(new Error('private credential details'), { status }); },
      },
    });
    const error = await api.close('poll', 'close-request-key').catch(reason => reason);
    expect(error).toBeInstanceOf(PollRequestError);
    expect(error).toMatchObject({ status, credential: true });
    expect(pollError(error, true)).toContain('Sign in again');
    expect(pollError(error, true)).not.toContain('private');
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps cancellation distinct from credential denial', async () => {
    const controller = new AbortController();
    const send = vi.fn();
    const api = createPollApi({
      origin: '', groupId: 'group', fetch: send,
      session: {
        identity: undefined,
        access: async () => {
          controller.abort();
          throw Object.assign(new Error('private'), { status: 401 });
        },
      },
    });
    const error = await api.list(undefined, controller.signal).catch(reason => reason);
    expect(error).not.toBeInstanceOf(PollRequestError);
    expect(error.message).toBe('Request cancelled');
    expect(send).not.toHaveBeenCalled();
  });
});
