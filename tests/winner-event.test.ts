import { describe, expect, it, vi } from 'vitest';
import type { Poll } from '../packages/polls-ui/model';
import { createEventApi } from '../packages/events-ui/api';
import { deviceTimeZone, winnerDraft, winnerInput, winningOption, zonedStart } from '../packages/events-ui/winner';

const poll: Poll = {
  id: '00000000-0000-4000-8000-000000000001', question: 'Where should we meet?',
  createdAt: '2026-01-01T00:00:00Z', closesAt: '2026-01-02T00:00:00Z',
  closedAt: '2026-01-02T00:00:00Z', state: 'closed', result: 'winner', winnerOptionId: 'a',
  options: [{ id: 'a', label: 'Park', votes: 2 }, { id: 'b', label: 'Cafe', votes: 1 }],
  totalVotes: 3, myOptionId: null,
};

describe('winner event draft', () => {
  it('copies the full question and winning label with editable defaults and blank date/time', () => {
    expect(winnerDraft(poll, 'Asia/Kolkata')).toEqual({
      title: poll.question, place: 'Park', date: '', time: '', timeZone: 'Asia/Kolkata', reminder: '60',
    });
    expect(deviceTimeZone()).toBeTruthy();
    for (const changed of [
      { ...poll, state: 'open' as const }, { ...poll, state: 'expired' as const },
      { ...poll, result: 'tie' as const }, { ...poll, result: 'no_votes' as const },
      { ...poll, closedAt: undefined }, { ...poll, winnerOptionId: 'missing' },
    ]) expect(winningOption(changed)).toBeUndefined();
    const long = winnerDraft({ ...poll, question: 'x'.repeat(200) }, 'UTC');
    expect(long.title).toHaveLength(200);
    expect(() => winnerInput({ ...long, date: '2028-02-29', time: '12:00' }, poll.id)).toThrow('120');
  });

  it('submits edited fields with the source and optional reminder', () => {
    const draft = { ...winnerDraft(poll, 'Asia/Kolkata'), title: 'Edited', place: 'Library',
      date: '2028-02-29', time: '12:00', reminder: '' };
    expect(winnerInput(draft, poll.id)).toEqual({
      title: 'Edited', place: 'Library', startsAt: '2028-02-29T06:30:00.000Z',
      timeZone: 'Asia/Kolkata', reminderMinutes: [], sourcePollId: poll.id,
    });
    expect(winnerInput({ ...draft, reminder: '0' }, poll.id).reminderMinutes).toEqual([0]);
    expect(winnerInput({ ...draft, reminder: '10080' }, poll.id).reminderMinutes).toEqual([10080]);
    for (const reminder of ['-1', '1.5', '10081', 'abc']) {
      expect(() => winnerInput({ ...draft, reminder }, poll.id)).toThrow('reminder');
    }
  });

  it('resolves selected zones, rejects gaps and chooses the earlier repeated hour', () => {
    expect(zonedStart('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(() => zonedStart('2026-03-08', '02:30', 'America/New_York')).toThrow('does not exist');
    expect(zonedStart('2026-01-01', '00:00', 'Asia/Kathmandu')).toBe('2025-12-31T18:15:00.000Z');
    expect(zonedStart('0001-01-01', '00:00', 'UTC')).toBe('0001-01-01T00:00:00.000Z');
    for (const [date, time, zone] of [
      ['2027-02-29', '12:00', 'UTC'], ['2028-02-29', '25:00', 'UTC'],
      ['2028-02-29', '12:60', 'UTC'], ['2028-02-29', '12:00', 'Invalid/Zone'],
    ]) expect(() => zonedStart(date, time, zone)).toThrow();
  });

  it('sends the source and reminder with the authenticated create request', async () => {
    const send = vi.fn(async () => new Response(JSON.stringify({ id: 'event' }), { status: 201 }));
    const api = createEventApi({ origin: '', groupId: 'group',
      session: { identity: undefined, access: async () => 'token' }, fetch: send });
    const input = winnerInput({ ...winnerDraft(poll, 'UTC'), date: '2028-02-29', time: '12:00' }, poll.id);
    await api.create(input, 'idempotency-key-123');
    const [, options] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(options.body))).toEqual(input);
    expect(options.headers).toMatchObject({ Authorization: 'Bearer token', 'Idempotency-Key': 'idempotency-key-123' });
  });
});
