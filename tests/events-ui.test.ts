import { describe, expect, it, vi } from 'vitest';
import { combinePages, refreshPages } from '../packages/events-ui/useEvents';
import { buildInput, defaultReminderMinutes, createEventApi, type EventItem } from '../packages/events-ui/api';
import { toggleReminderSelection } from '../packages/events-ui/screen';

const event: EventItem = {
  id: 'e1',
  organizerId: 'u1',
  details: {
    title: 'Walk',
    startsAt: '2027-01-16T06:30:00.000Z',
    timeZone: 'Asia/Kolkata',
    place: 'Park',
  },
  rsvpCounts: { yes: 1, no: 0, maybe: 0 },
};

const session = { identity: undefined, access: vi.fn(async () => 'member-token') };

describe('events UI API', () => {
  it('refreshes the loaded window with new cursors and no overlapping rows', async () => {
    const signal = new AbortController().signal;
    const newer = { ...event, rsvpCounts: { yes: 0, no: 0, maybe: 1 } };

    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [event], nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [newer], nextCursor: 'last' });

    expect(await refreshPages(list, 105, signal)).toEqual({ items: [newer], nextCursor: 'last' });

    expect(list.mock.calls).toEqual([
      [undefined, signal, 100],
      ['next', signal, 5],
    ]);
  });

  it('stops requesting pages when a foreground write interrupts refresh', async () => {
    const controller = new AbortController();

    const list = vi.fn(async () => {
      controller.abort();
      return { items: [event], nextCursor: 'next' };
    });

    await refreshPages(list, 110, controller.signal);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('keeps one row per ID across overlaps, retries and repeated rows', () => {
    const newer = { ...event, rsvpCounts: { yes: 2, no: 0, maybe: 0 } };
    const second = { ...event, id: 'e2' };
    const page = [newer, second, second];
    const result = combinePages([event], page);
    expect(result).toEqual([newer, second]);
    expect(combinePages(result, page)).toEqual(result);
  });

  it('builds a validated UTC instant and local zone', () => {
    const input = buildInput({
      title: ' Walk ',
      place: ' Park ',
      date: '2027-01-16',
      time: '12:00',
    });

    expect(input).toMatchObject({
      title: 'Walk',
      place: 'Park',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });

    expect(new Date(input.startsAt).toISOString()).toBe(input.startsAt);

    expect(() => buildInput({ title: 'x', place: 'p', date: '2027-02-30', time: '12:00' })).toThrow(
      /valid local date/,
    );
  });

  it('defaults the form to one hour, permits deselecting all reminders, and keeps every offset', () => {
    const draft = { title: 'Walk', place: 'Park', date: '2027-01-16', time: '12:00' };

    expect(defaultReminderMinutes).toEqual([60]);
    expect(buildInput(draft).reminderMinutes).toEqual([60]);
    expect(buildInput({ ...draft, reminderMinutes: [] }).reminderMinutes).toEqual([]);
    expect(buildInput({ ...draft, reminderMinutes: [...defaultReminderMinutes] }).reminderMinutes)
      .toEqual([60]);
    expect(toggleReminderSelection([...defaultReminderMinutes], 60)).toEqual([]);
    expect(buildInput({ ...draft, reminderMinutes: [15, 1, 0] }).reminderMinutes).toEqual([
      15, 1, 0,
    ]);
  });

  it('sends signed list, detail, create and RSVP requests to the group route', async () => {
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ items: [event], nextCursor: 'cursor' }), { status: 200 }),
    );

    const api = createEventApi({
      origin: 'https://gateway.test',
      groupId: 'g1',
      session,
      fetch: send,
    });

    await api.list();
    await api.list('a+b');
    await api.detail('e1');
    await api.create(event.details, 'retry-key');
    await api.answer('e1', 'maybe');
    const base = 'https://gateway.test/v1/groups/g1/events';

    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [base + '?limit=5', 'GET'],
      [base + '?limit=5&cursor=a%2Bb', 'GET'],
      [base + '/e1', 'GET'],
      [base, 'POST'],
      [base + '/e1/rsvp', 'PUT'],
    ]);

    expect(send.mock.calls[3][1]?.headers).toMatchObject({ 'Idempotency-Key': 'retry-key' });
    expect(send.mock.calls[3][1]?.body).toBe(JSON.stringify(event.details));
    expect(send.mock.calls[4][1]?.body).toBe(JSON.stringify({ choice: 'maybe' }));
    expect(send.mock.calls[0][0]).toBe('https://gateway.test/v1/groups/g1/events?limit=5');

    expect((send.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer member-token',
    });
  });

  it.each([
    { title: ' ' },
    { title: 'x'.repeat(121) },
    { place: 'x'.repeat(201) },
    { time: '24:01' },
  ])('rejects invalid drafts %o', invalid => {
    expect(() =>
      buildInput({ title: 'Walk', place: 'Park', date: '2027-01-16', time: '12:00', ...invalid }),
    ).toThrow();
  });

  it.each([401, 403])('surfaces denied status %s for immediate access loss', async status => {
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ code: status === 401 ? 'INVALID_SESSION' : 'ACCESS_DENIED' }),
          { status },
        ),
    );

    const api = createEventApi({
      origin: 'https://gateway.test',
      groupId: 'g1',
      session,
      fetch: send,
    });

    await expect(api.list()).rejects.toMatchObject({ status });
  });
});
