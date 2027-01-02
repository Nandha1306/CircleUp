import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventItem } from '../packages/events-ui/api';

// A very small stand-in for React, enough to run the shared screen hook without a browser:
// state lives in numbered slots, and render() runs the hook again after a change.
const host = vi.hoisted(() => {
  type Effect = { deps?: unknown[]; cleanup?: () => void };
  const slots: unknown[] = [];
  let position = 0;
  let queue: (() => void)[] = [];
  const same = (a?: unknown[], b?: unknown[]) =>
    Boolean(a && b) && a!.length === b!.length && a!.every((value, i) => Object.is(value, b![i]));

  return {
    useState<T>(initial: T | (() => T)) {
      const slot = position++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial;
      const set = (next: T | ((old: T) => T)) => {
        slots[slot] = typeof next === 'function' ? (next as (old: T) => T)(slots[slot] as T) : next;
      };

      return [slots[slot] as T, set] as const;
    },
    useRef<T>(current: T) {
      const slot = position++;
      return (slots[slot] ??= { current }) as { current: T };
    },
    useMemo<T>(make: () => T, deps: unknown[]) {
      const slot = position++;
      const saved = slots[slot] as { deps: unknown[]; value: T } | undefined;
      if (!saved || !same(saved.deps, deps)) slots[slot] = { deps, value: make() };

      return (slots[slot] as { value: T }).value;
    },
    useEffect(run: () => void | (() => void), deps?: unknown[]) {
      const slot = position++;
      const saved = (slots[slot] ??= {}) as Effect;
      if (same(saved.deps, deps)) return;

      queue.push(() => {
        saved.cleanup?.();
        saved.deps = deps;
        saved.cleanup = run() ?? undefined;
      });
    },
    render<T>(hook: () => T): T {
      let result!: T;
      do {
        queue = [];
        position = 0;
        result = hook();
        for (const effect of queue) effect();
      } while (queue.length);

      return result;
    },
    unmount() {
      for (const slot of slots) (slot as Effect | undefined)?.cleanup?.();
      slots.length = 0;
    },
  };
});

vi.mock('react', () => host);

import { useEventScreen } from '../packages/events-ui/screen';

const saved: EventItem = {
  id: 'e1',
  organizerId: 'u1',
  details: {
    title: 'Walk',
    startsAt: '2027-01-16T06:30:00.000Z',
    timeZone: 'Asia/Kolkata',
    place: 'Park',
    reminderMinutes: [15],
  },
  version: 3,
  canManage: true,
  rsvpCounts: { yes: 1, no: 0, maybe: 0 },
};

type Sent = { method: string; path: string; key?: string; body?: Record<string, unknown> };

/** Run the screen against a pretend server holding one event. */
function setup(first: EventItem = saved) {
  const server = {
    event: first,
    sent: [] as Sent[],
    lists: [] as { path: string; signal?: AbortSignal }[],
    holdFirstList: false,
    releaseFirstList: undefined as (() => void) | undefined,
    fail: undefined as { status: number; code: string } | undefined,
  };
  const call = { callId: '55555555-5555-4555-8555-555555555555', expiresAt: '2030-01-01T00:00:00Z' };
  let keys = 0;

  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.split('/events')[1];
    if (path.endsWith('/rsvps')) return Response.json({ items: [{ userId: 'u1', choice: 'yes' }] });
    if (init.method === 'GET') {
      if (path.startsWith('?')) {
        server.lists.push({ path, signal: init.signal as AbortSignal | undefined });
        if (server.holdFirstList && server.lists.length === 1) {
          return await new Promise<Response>(resolve => {
            server.releaseFirstList = () => resolve(Response.json({ items: [server.event] }));
          });
        }
      }
      return Response.json(path.startsWith('?') ? { items: [server.event] } : server.event);
    }

    server.sent.push({ method: init.method!, path, key: headers['Idempotency-Key'], body });
    if (server.fail) return Response.json({ code: server.fail.code }, { status: server.fail.status });
    if (path.endsWith('/call')) return Response.json(call, { status: 201 });

    const details = { ...body };
    delete details.version;
    server.event = {
      ...server.event,
      version: server.event.version + 1,
      ...(path.endsWith('/cancel')
        ? { cancelledAt: '2027-01-15T00:00:00.000Z' }
        : { details: details as EventItem['details'] }),
    };

    return Response.json(server.event);
  });

  const props = {
    session: { identity: undefined, access: async () => 'token' },
    groupId: 'g1', groupName: 'Friends', version: 0, origin: '',
  };
  const screen = () => host.render(() => useEventScreen(props, () => 'key-' + ++keys));

  /** Let the finished requests update the state. */
  const settle = async () => {
    screen();
    await new Promise(resolve => setTimeout(resolve, 5));
    return screen();
  };

  /** Load the list and open the event. */
  const open = async () => {
    (await settle()).open('e1');
    return settle();
  };

  return { server, screen, settle, open };
}

describe('editing and cancelling on the shared events screen', () => {
  afterEach(() => {
    host.unmount();
    vi.unstubAllGlobals();
  });

  it.each(['audio', 'video'] as const)('starts %s for the open event once and supplies the accepted call to navigation', async mode => {
    const { server, open, screen, settle } = setup();
    await open();
    const join = vi.fn();
    screen().startCall(mode, join); screen().startCall(mode, join);
    await settle();
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0]).toMatchObject({ method: 'POST', path: '/e1/call', body: { mode } });
    expect(join).toHaveBeenCalledExactlyOnceWith('55555555-5555-4555-8555-555555555555');
  });
  it.each([
    [409, 'CALL_ALREADY_ACTIVE', 'already'],
    [403, 'FEATURE_DISABLED', 'turned off'],
    [403, 'ACCESS_DENIED', 'access'],
  ] as const)('does not navigate after %i %s', async (status, code, text) => {
    const { server, open, screen, settle } = setup();
    await open(); server.fail = { status, code };
    const join = vi.fn(); screen().startCall('audio', join);
    const ui = await settle();
    expect(join).not.toHaveBeenCalled();
    expect(ui.error.toLowerCase()).toContain(text);
    if (code === 'ACCESS_DENIED') expect(ui.denied).toBe(true);
  });

  it('prefills the form, saves with the loaded version and returns to the event', async () => {
    const { server, screen, settle, open } = setup();
    (await open()).editEvent();

    let ui = screen();
    expect(ui).toMatchObject({
      editing: true, editingSaved: true, formTimeZone: 'Asia/Kolkata', reminderMinutes: [15],
      draft: { title: 'Walk', place: 'Park', date: '2027-01-16', time: '12:00' },
    });

    ui.change('title', 'Long walk');
    void screen().submit();
    ui = await settle();

    expect(server.sent).toEqual([{
      method: 'PUT', path: '/e1', key: 'key-1',
      body: { ...saved.details, title: 'Long walk', version: 3 },
    }]);
    expect(ui).toMatchObject({ editing: false, editingSaved: false, notice: 'Event updated.', detail: { version: 4 } });

    // The next new event starts from an empty form again.
    ui.back();
    screen().edit(true);
    expect(screen()).toMatchObject({ editingSaved: false, draft: { title: '' }, reminderMinutes: [60] });
  });

  it('keeps the draft on a conflict and shows the latest event when the form is closed', async () => {
    const { server, screen, settle, open } = setup();
    (await open()).editEvent();
    screen().change('title', 'Long walk');
    server.event = { ...saved, version: 4, details: { ...saved.details, title: 'Run' } };
    server.fail = { status: 409, code: 'VERSION_CONFLICT' };

    void screen().submit();
    let ui = await settle();
    expect(ui).toMatchObject({ editing: true, denied: false, canRetry: false, draft: { title: 'Long walk' } });
    expect(ui.error).toMatch(/Someone else changed this event/);

    ui.edit(false);
    ui = await settle();
    expect(ui).toMatchObject({ editing: false, error: '', detail: { version: 4, details: { title: 'Run' } } });
  });

  it('reuses the key when an unanswered edit is sent again', async () => {
    const { server, screen, settle, open } = setup();
    (await open()).editEvent();
    screen().change('place', 'Beach');
    server.fail = { status: 503, code: 'DEPENDENCY_UNAVAILABLE' };
    void screen().submit();
    await settle();

    server.fail = undefined;
    void screen().submit();
    await settle();
    expect(server.sent.map(request => request.key)).toEqual(['key-1', 'key-1']);
  });

  it('cancels only after the confirmation', async () => {
    const { server, screen, settle, open } = setup();
    let ui = await open();
    ui.confirmCancel();
    ui.requestCancel();
    screen().keepEvent();
    expect(screen().confirmingCancel).toBe(false);
    expect(server.sent).toEqual([]);

    screen().requestCancel();
    screen().confirmCancel();
    ui = await settle();
    expect(server.sent).toEqual([{ method: 'POST', path: '/e1/cancel', key: 'key-1', body: undefined }]);
    expect(ui).toMatchObject({ notice: 'Event cancelled.', detail: { cancelledAt: expect.any(String) } });

    ui.editEvent();
    expect(screen().editing).toBe(false);
  });

  it('leaves edit mode after confirming cancellation from the edit form', async () => {
    const { server, screen, settle, open } = setup();
    (await open()).editEvent();
    screen().requestCancel();
    expect(screen().confirmingCancel).toBe(true);
    screen().confirmCancel();
    const ui = await settle();

    expect(server.sent).toEqual([{ method: 'POST', path: '/e1/cancel', key: 'key-1', body: undefined }]);
    expect(ui).toMatchObject({ editing: false, detail: { cancelledAt: expect.any(String) } });
  });

  it('switches periods, aborts old paging and starts at the correct first page', async () => {
    const { server, screen, settle } = setup();
    server.holdFirstList = true;
    screen();
    await new Promise(resolve => setTimeout(resolve, 5));
    const firstSignal = server.lists[0].signal;

    screen().changePeriod('past');
    expect(screen()).toMatchObject({ period: 'past', items: [], detail: undefined });
    await settle();
    expect(firstSignal?.aborted).toBe(true);
    expect(server.lists.at(-1)?.path).toBe('?limit=5&period=past');
    server.releaseFirstList?.();
    await settle();

    screen().changePeriod('upcoming');
    expect(screen()).toMatchObject({ period: 'upcoming', items: [], detail: undefined });
    await settle();
    expect(server.lists.at(-1)?.path).toBe('?limit=5');
  });

  it("explains when this device does not know the event's time zone", async () => {
    const { server, screen, settle, open } = setup({
      ...saved, details: { ...saved.details, timeZone: 'Mars/Base' },
    });
    const ui = await open();

    expect(() => ui.editEvent()).not.toThrow();
    expect(screen()).toMatchObject({ editing: false, editingSaved: false });
    expect(screen().validation).toContain('cannot show the time zone Mars/Base');
    expect(server.sent).toEqual([]);

    // The message belongs to this event and goes away with it.
    screen().back();
    expect((await settle()).validation).toBe('');
  });

  it('does nothing for a member who may not manage the event', async () => {
    const { screen, open } = setup({ ...saved, canManage: false });
    const ui = await open();
    ui.editEvent();
    ui.requestCancel();
    expect(screen()).toMatchObject({ editing: false, confirmingCancel: false });
  });
});
