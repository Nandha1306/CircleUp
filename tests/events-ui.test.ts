import { describe, expect, it, vi } from 'vitest';
import { combinePages, refreshPages } from '../packages/events-ui/useEvents';
import { buildInput, defaultReminderMinutes, createEventApi, type EventItem } from '../packages/events-ui/api';
import { finalRefusal } from '../packages/events-ui/useEvents';
import {
  editInput,
  eventDraft,
  reminderOptions,
  toggleReminderSelection,
} from '../packages/events-ui/screen';

const event: EventItem = {
  id: 'e1',
  organizerId: 'u1',
  details: {
    title: 'Walk',
    startsAt: '2027-01-16T06:30:00.000Z',
    timeZone: 'Asia/Kolkata',
    place: 'Park',
  },
  version: 3,
  canManage: true,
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
      [undefined, signal, 100, 'upcoming'],
      ['next', signal, 5, 'upcoming'],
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
    await api.list(undefined, undefined, 5, 'past');
    await api.detail('e1');
    await api.create(event.details, 'retry-key');
    await api.answer('e1', 'maybe');
    const base = 'https://gateway.test/v1/groups/g1/events';

    expect(send.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [base + '?limit=5', 'GET'],
      [base + '?limit=5&cursor=a%2Bb', 'GET'],
      [base + '?limit=5&period=past', 'GET'],
      [base + '/e1', 'GET'],
      [base, 'POST'],
      [base + '/e1/rsvp', 'PUT'],
    ]);

    expect(send.mock.calls[4][1]?.headers).toMatchObject({ 'Idempotency-Key': 'retry-key' });
    expect(send.mock.calls[4][1]?.body).toBe(JSON.stringify(event.details));
    expect(send.mock.calls[5][1]?.body).toBe(JSON.stringify({ choice: 'maybe' }));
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

  it("fills the edit form in the event's own time zone and sends the loaded version", () => {
    const draft = eventDraft(event);
    expect(draft).toEqual({ title: 'Walk', place: 'Park', date: '2027-01-16', time: '12:00' });

    // 14:30 in Kolkata is 09:00 UTC, wherever this test runs.
    expect(editInput(event, { ...draft, time: '14:30' }, [15])).toEqual({
      title: 'Walk',
      place: 'Park',
      startsAt: '2027-01-16T09:00:00.000Z',
      timeZone: 'Asia/Kolkata',
      reminderMinutes: [15],
      version: 3,
    });
    expect(() => editInput(event, { ...draft, date: '2027-02-30' }, [])).toThrow(/valid date/);
    expect(() => editInput(event, { ...draft, title: ' ' }, [])).toThrow(/title/);
  });

  it('keeps the exact saved start when only other fields were edited', () => {
    // The form shows minutes only; this event was saved through the API with seconds.
    const precise = { ...event, details: { ...event.details, startsAt: '2027-01-16T06:30:15.5Z' } };
    const saved = editInput(precise, { ...eventDraft(precise), title: 'Long walk' }, []);
    expect(saved).toMatchObject({ title: 'Long walk', startsAt: '2027-01-16T06:30:15.5Z' });
  });

  it('offers a saved reminder that is not one of the usual choices', () => {
    expect(reminderOptions([45, 15]).map(option => option.label)).toEqual([
      '1 hour before', '45 minutes before', '15 minutes before', '1 minute before', 'At start',
    ]);
    expect(reminderOptions()).toHaveLength(4);
  });

  it('sends edits and cancellations with their retry keys', async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ ...event, version: 4 }));
    const api = createEventApi({ origin: '', groupId: 'g1', session, fetch: send });
    const input = editInput(event, eventDraft(event), [60]);

    await api.update('e1', input, 'edit-key');
    await api.cancel('e1', 'cancel-key');

    const [edit, cancel] = send.mock.calls;
    expect(edit[0]).toBe('/v1/groups/g1/events/e1');
    expect(edit[1]).toMatchObject({
      method: 'PUT', body: JSON.stringify(input), headers: { 'Idempotency-Key': 'edit-key' },
    });
    expect(cancel[0]).toBe('/v1/groups/g1/events/e1/cancel');
    expect(cancel[1]).toMatchObject({ method: 'POST', body: undefined, headers: { 'Idempotency-Key': 'cancel-key' } });
  });

  it('explains refusals without treating them as lost access', () => {
    expect(finalRefusal('VERSION_CONFLICT')).toMatch(/Someone else changed this event/);
    expect(finalRefusal('EVENT_CANCELLED')).toMatch(/cancelled/);
    expect(finalRefusal('EVENT_MANAGER_REQUIRED')).toMatch(/organizer or a circle owner/);
    expect(finalRefusal('ACCESS_DENIED')).toBeUndefined();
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
