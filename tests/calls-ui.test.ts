import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createCallApi } from '../packages/calls-ui/api';
import { Calls, memberName } from '../packages/calls-ui/Calls';
import { CallController } from '../packages/calls-ui/controller';
import { Ringer, circlesChanged, refreshRingingCalls, type Circle, type RingerOptions } from '../packages/calls-ui/ringer';
import { CallError, isRinging, type Call, type CallApi, type CallRoom, type RoomEvents } from '../packages/calls-ui/model';

const live: Call = {
  id: 'c1',
  mode: 'video',
  status: 'ringing',
  expiresAt: '2090-01-01T00:00:00Z',
  startedBy: 'caller',
  ringsUntil: '2090-01-01T00:00:00Z',
  response: 'none',
  declinedCount: 0,
};

/** Build a controller over a fake API and fake rooms that record what happens. */
function setup(overrides: Partial<CallApi> = {}, device: Partial<CallRoom> = {}) {
  let current: Call | undefined;
  let grants = 0;
  const rooms: (CallRoom & { events: RoomEvents; tokens: string[] })[] = [];
  const api = {
    active: vi.fn(async () => current),
    start: vi.fn(async () => (current = live)),
    join: vi.fn(async () => ({ signalingUrl: 'ws://test', token: 'secret-token-' + ++grants, expiresAt: '' })),
    decline: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    end: vi.fn(async () => { current = undefined; }),
    ...overrides,
  } satisfies CallApi;
  const controller = new CallController(api, async events => {
    const room = {
      events,
      tokens: [] as string[],
      connect: vi.fn(async (_url: string, token: string) => { room.tokens.push(token); }),
      setMicrophone: vi.fn(async () => {}),
      setCamera: vi.fn(async () => {}),
      participants: () => [],
      canPlayAudio: () => true,
      startAudio: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      ...device,
    };
    rooms.push(room);
    return room;
  });

  return {
    api,
    controller,
    rooms,
    /** Change what the server reports as the live call. */
    server: (call?: Call) => { current = call; },
  };
}

/** Make a promise that the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });

  return { promise, resolve };
}

afterEach(() => vi.unstubAllGlobals());

describe('Call controller', () => {
  it('starts, joins and turns on microphone and camera', async () => {
    const { controller, api, rooms } = setup();
    await controller.refresh();
    expect(controller.getState()).toMatchObject({ phase: 'idle', call: undefined, notice: '' });

    await controller.start('video');

    expect(api.join).toHaveBeenCalledWith('c1');
    expect(rooms[0].setCamera).toHaveBeenCalledWith(true);
    expect(controller.getState()).toMatchObject({ phase: 'in-call', micOn: true, cameraOn: true });
  });

  it('joins the existing call when someone else started first', async () => {
    const { controller, server, api } = setup({
      start: vi.fn(async () => { throw new CallError(409, 'CALL_ALREADY_ACTIVE'); }),
    });
    server({ ...live, mode: 'audio' });
    await controller.start('audio');

    expect(api.join).toHaveBeenCalledWith('c1');
    expect(controller.getState().phase).toBe('in-call');
  });

  it('passes calleeId when starting a one-to-one call', async () => {
    const { controller, api } = setup({
      start: vi.fn(async (_mode, calleeId) => ({ ...live, calleeId })),
    });

    await controller.start('audio', 'ben');

    expect(api.start).toHaveBeenCalledWith('audio', 'ben');
    expect(api.join).toHaveBeenCalledWith('c1');
    expect(controller.getState().call?.calleeId).toBe('ben');
  });

  it('stops saying that the call is ringing once this member has answered it', async () => {
    const people = [{ id: 'me', self: true }, { id: 'caller', self: false }] as never;
    const { controller, server } = setup({
      join: async () => {
        server({ ...live, status: 'active' });
        return { signalingUrl: 'ws://test', token: 'token', expiresAt: '' };
      },
    }, { participants: () => people });
    server(live);
    await controller.refresh();

    await controller.join();

    await vi.waitFor(() => expect(controller.getState().call?.status).toBe('active'));
    expect(controller.getState().phase).toBe('in-call');
  });

  it('never auto-joins a live group call when a one-to-one start loses the race', async () => {
    const { controller, server, api } = setup({
      start: vi.fn(async () => { throw new CallError(409, 'CALL_ALREADY_ACTIVE'); }),
    });
    server({ ...live, mode: 'audio' });

    await controller.start('audio', 'ben');

    expect(api.join).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', call: { ...live, mode: 'audio' }, notice: 'busy' });
  });

  it('never auto-joins a live one-to-one call when a group start loses the race', async () => {
    const direct: Call = { ...live, mode: 'audio', calleeId: 'ben' };
    const { controller, server, api } = setup({
      start: vi.fn(async () => { throw new CallError(409, 'CALL_ALREADY_ACTIVE'); }),
    });
    server(direct);

    await controller.start('audio');

    expect(api.join).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', call: direct, notice: 'busy' });
  });

  it.each([
    ['CIRCLE_BUSY', 409, 'busy'],
    ['UNKNOWN_MEMBER', 404, 'member_gone'],
  ])('explains a refused start: %s', async (code, status, notice) => {
    const { controller, api } = setup({
      start: vi.fn(async () => { throw new CallError(status, code); }),
    });

    await controller.start('audio', 'ben');

    expect(api.join).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice, busy: false });
  });

  it.each([
    ['CALL_FULL', 409, 'full'],
    ['CALL_ENDED', 409, 'ended'],
    ['CALLS_DISABLED', 403, 'disabled'],
    ['DEPENDENCY_UNAVAILABLE', 503, 'unavailable'],
  ])('explains a refused join: %s', async (code, status, notice) => {
    const { controller, server, rooms } = setup({
      join: vi.fn(async () => { throw new CallError(status, code); }),
    });
    server(live);
    await controller.refresh();
    await controller.join();

    expect(controller.getState()).toMatchObject({ phase: 'idle', notice, busy: false });
    expect(rooms).toHaveLength(0);
  });

  it('stays in the call to listen when devices are denied', async () => {
    const denied = async (on: boolean) => { if (on) throw new Error('NotAllowedError'); };
    const { controller, rooms } = setup({}, { setMicrophone: denied, setCamera: denied });
    await controller.start('video');

    expect(controller.getState()).toMatchObject({
      phase: 'in-call',
      micOn: false,
      micBlocked: true,
      cameraBlocked: true,
    });
    expect(rooms[0].disconnect).not.toHaveBeenCalled();
  });

  it('gets a new grant on every attempt and never keeps a token', async () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    let fail = true;
    const { controller, rooms, api, server } = setup({}, {
      connect: vi.fn(async () => { if (fail) throw new Error('no network'); }),
    });
    server(live);
    await controller.refresh();
    await controller.join();
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'connect_failed', call: live });
    expect(api.leave).toHaveBeenCalledWith('c1');

    fail = false;
    await controller.join();

    expect(api.join).toHaveBeenCalledTimes(2);
    expect(rooms).toHaveLength(2);
    expect(JSON.stringify(controller.getState())).not.toContain('secret-token');
    expect(storage.setItem).not.toHaveBeenCalled();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('closes media when the call ends elsewhere', async () => {
    const { controller, rooms, server } = setup();
    await controller.start('audio');
    server({ ...live, status: 'active' });
    await controller.refresh();
    server(undefined);
    await controller.refresh();

    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'ended', micOn: false });
  });

  it('offers a rejoin after a disconnect and reports reconnecting', async () => {
    const { controller, rooms } = setup();
    await controller.start('audio');
    rooms[0].events.reconnecting();
    expect(controller.getState().phase).toBe('reconnecting');
    rooms[0].events.reconnected();
    expect(controller.getState().phase).toBe('in-call');

    rooms[0].events.disconnected();
    await vi.waitFor(() => expect(controller.getState().call?.id).toBe('c1'));
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'disconnected' });
  });

  it('keeps the call during an outage but drops it when access is lost', async () => {
    let error: CallError | undefined;
    const { controller, rooms } = setup({
      active: vi.fn(async () => { if (error) throw error; return live; }),
    });
    await controller.start('audio');
    error = new CallError(503, 'DEPENDENCY_UNAVAILABLE');
    await controller.refresh();
    expect(controller.getState().phase).toBe('in-call');

    error = new CallError(403, 'MEMBERSHIP_REQUIRED');
    await controller.refresh();
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'denied' });
  });

  it('stops media and leaves when the screen is disposed, as on a group switch', async () => {
    const { controller, rooms, api } = setup();
    await controller.start('audio');
    controller.dispose();

    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(api.leave).toHaveBeenCalledWith('c1', false);
  });

  it('cleans up a join that finishes after disposal', async () => {
    const grant = deferred<{ signalingUrl: string; token: string; expiresAt: string }>();
    const { controller, rooms, api, server } = setup({ join: vi.fn(() => grant.promise) });
    server(live);
    await controller.refresh();
    const joining = controller.join();
    controller.dispose();
    grant.resolve({ signalingUrl: 'ws://test', token: 'secret-token', expiresAt: '' });
    await joining;

    expect(rooms).toHaveLength(0);
    expect(api.leave).toHaveBeenCalledWith('c1');
  });

  it('does not open devices twice on a double press', async () => {
    const gate = deferred<void>();
    let slow = false;
    const setMicrophone = vi.fn(async () => { if (slow) await gate.promise; });
    const { controller } = setup({}, { setMicrophone });
    await controller.start('audio');
    await controller.toggleMicrophone();
    slow = true;
    const first = controller.toggleMicrophone();
    await controller.toggleMicrophone();
    gate.resolve();
    await first;

    expect(setMicrophone).toHaveBeenCalledTimes(3);
  });

  it('shows the server refusal to end and leaves cleanly', async () => {
    const { controller, api } = setup({ end: vi.fn(async () => { throw new CallError(403, 'END_DENIED'); }) });
    await controller.start('audio');
    await controller.end();
    expect(controller.getState()).toMatchObject({ phase: 'in-call', notice: 'end_denied' });

    await controller.leave();
    expect(api.leave).toHaveBeenCalledWith('c1', false);
    expect(controller.getState().phase).toBe('idle');
  });

  it('declines one call, even offline, but not the next one', async () => {
    const { controller, server, api } = setup({
      decline: vi.fn(async () => { throw new CallError(503, 'DEPENDENCY_UNAVAILABLE'); }),
    });
    server(live);
    await controller.refresh();
    await controller.decline();
    expect(api.decline).toHaveBeenCalledWith('c1');
    expect(controller.getState()).toMatchObject({ declined: true, notice: 'unavailable' });

    server({ ...live, id: 'c2' });
    await controller.refresh();
    expect(controller.getState().declined).toBe(false);

    // Declined on another device.
    server({ ...live, id: 'c2', response: 'declined' });
    await controller.refresh();
    expect(controller.getState().declined).toBe(true);
  });

  it('joins a call answered elsewhere, but never a different one', async () => {
    const { controller, server, api } = setup();
    server({ ...live, id: 'c2' });
    await controller.answer('c1');
    expect(api.join).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'ended', busy: false });

    // The screen also refreshes when it opens; that must not cancel the answer.
    await Promise.all([controller.refresh(), controller.answer('c2'), controller.refresh()]);
    expect(api.join).toHaveBeenCalledTimes(1);
    expect(controller.getState().phase).toBe('in-call');
  });

  it('tells the caller when no one joined', async () => {
    const { controller, server } = setup();
    await controller.start('audio');
    server(undefined);
    await controller.refresh();
    expect(controller.getState().notice).toBe('unanswered');
  });
});

describe('Ringing', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }); });
  afterEach(() => { vi.useRealTimers(); });

  /** Build a ringer over fake circles, calls and live updates. */
  function ringer(names: string[]) {
    const calls = new Map<string, Call | Error>();
    const feeds: { ids: Set<string>; closed: boolean; events: Parameters<RingerOptions['feed']>[0] }[] = [];
    let circles: Circle[] = names.map(id => ({ id, name: 'Circle ' + id, status: 'active' }));
    const update = vi.fn();
    const members = vi.fn(async () => [{ userId: 'caller', role: 'member', displayName: 'Ana' }]);
    const watcher = new Ringer({
      selfId: 'me',
      circles: async () => circles,
      active: async id => {
        const call = calls.get(id);
        if (call instanceof Error) throw call;
        return call;
      },
      members,
      feed: events => {
        const feed = { ids: new Set<string>(), closed: false, events };
        feeds.push(feed);
        return {
          subscribe: id => { feed.ids.add(id); },
          unsubscribe: id => { feed.ids.delete(id); },
          connect: () => {},
          close: () => { feed.closed = true; },
        };
      },
      update,
    });

    return {
      watcher,
      calls,
      feeds,
      members,
      update,
      setCircles: (next: Circle[]) => { circles = next; },
      /** The ids that ring now. */
      ringing: () => update.mock.lastCall![0].map((item: { call: Call }) => item.call.id),
      changed: (id: string) => feeds.at(-1)!.events.changed(id, new AbortController().signal),
    };
  }

  const ring = (id: string, change: Partial<Call> = {}): Call =>
    ({ ...live, id, ringsUntil: new Date(Date.now() + 60_000).toISOString(), ...change });

  it('rings only people who have not answered, and only in time', () => {
    const now = Date.parse('2030-01-01T00:00:00Z');
    const call: Call = { ...live, ringsUntil: '2030-01-01T00:01:00Z' };

    expect(isRinging(call, 'me', now)).toBe(true);
    // Others may already be talking; this person is still invited.
    expect(isRinging({ ...call, status: 'active' }, 'me', now)).toBe(true);
    expect(isRinging(call, 'caller', now)).toBe(false);
    expect(isRinging({ ...call, response: 'declined' }, 'me', now)).toBe(false);
    expect(isRinging({ ...call, response: 'left' }, 'me', now)).toBe(false);
    expect(isRinging({ ...call, status: 'ended' }, 'me', now)).toBe(false);
    expect(isRinging(call, 'me', now + 60_000)).toBe(false);
  });

  it('rings for any circle and stops when answered, ended or out of time', async () => {
    const { watcher, calls, ringing, changed, update } = ringer(['a', 'b']);
    await watcher.check();
    calls.set('b', ring('c1'));
    await changed('b');
    expect(ringing()).toEqual(['c1']);

    watcher.handle('c1');
    expect(ringing()).toEqual([]);

    calls.set('a', ring('c2'));
    await changed('a');
    expect(ringing()).toEqual(['c2']);
    calls.set('a', ring('c2', { response: 'joined' }));
    await changed('a');
    expect(ringing()).toEqual([]);
    expect(update.mock.lastCall![1]).toBe(true);

    calls.set('a', ring('c3'));
    await changed('a');
    await vi.advanceTimersByTimeAsync(60_100);
    expect(ringing()).toEqual([]);
    watcher.close();
  });

  it('names the caller after it starts to ring, and rings without a name too', async () => {
    const { watcher, calls, changed, update, members } = ringer(['a']);
    await watcher.check();
    calls.set('a', ring('c1'));
    await changed('a');
    await vi.advanceTimersByTimeAsync(0);
    const shown = update.mock.calls.map(([ringing]) => ringing[0]?.caller);
    expect(shown.slice(-2)).toEqual([undefined, 'Ana']);

    members.mockRejectedValueOnce(new Error('offline'));
    calls.set('a', ring('c2'));
    await changed('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(update.mock.lastCall![0]).toMatchObject([{ call: { id: 'c2' }, caller: undefined }]);
    watcher.close();
  });

  it('follows circle changes, survives failures and reconnects after a refusal', async () => {
    const { watcher, calls, feeds, ringing, changed, setCircles } = ringer(['a']);
    await watcher.check();
    calls.set('a', new CallError(503, 'DEPENDENCY_UNAVAILABLE'));
    await expect(changed('a')).resolves.toBeUndefined();
    calls.set('a', ring('c1'));
    await watcher.check();
    expect(ringing()).toEqual(['c1']);

    const circle = (id: string, status = 'active') => ({ id, name: id, status });
    setCircles([circle('b'), circle('waiting', 'forming')]);
    await watcher.check();
    expect([...feeds[0].ids]).toEqual(['b']);
    expect(ringing()).toEqual([]);

    feeds[0].events.denied();
    await watcher.check();
    expect(feeds).toHaveLength(2);
    expect([...feeds[1].ids]).toEqual(['b']);
    watcher.close();
    expect(feeds[1].closed).toBe(true);
  });

  it('rereads an existing circle after a push tap and ignores taps after logout', async () => {
    const { watcher, calls, ringing } = ringer(['a']);
    watcher.start();
    await vi.advanceTimersByTimeAsync(0);
    calls.set('a', ring('missed-live-update'));
    refreshRingingCalls();
    await vi.advanceTimersByTimeAsync(0);
    expect(ringing()).toEqual(['missed-live-update']);
    watcher.close();
    calls.clear();
    refreshRingingCalls();
    await vi.advanceTimersByTimeAsync(0);
    expect(ringing()).toEqual(['missed-live-update']);
  });

  it('watches a new circle at once when the app reports a change', async () => {
    const { watcher, feeds, setCircles, calls, changed, ringing } = ringer(['a']);
    watcher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect([...feeds[0].ids]).toEqual(['a']);

    setCircles(['a', 'b'].map(id => ({ id, name: id, status: 'active' })));
    // The second report arrives while the first check is still running.
    circlesChanged();
    circlesChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect([...feeds[0].ids]).toEqual(['a', 'b']);

    calls.set('b', ring('c1'));
    await changed('b');
    expect(ringing()).toEqual(['c1']);

    // A signed-out member's ringer no longer listens.
    watcher.close();
    setCircles([]);
    circlesChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect([...feeds[0].ids]).toEqual(['a', 'b']);
  });

  it('repeats a check when circles change while the list is being read', async () => {
    const { watcher, feeds, setCircles } = ringer(['a']);
    const first = watcher.check();
    setCircles(['a', 'b'].map(id => ({ id, name: id, status: 'active' })));
    await watcher.check();
    await first;
    expect([...feeds[0].ids]).toEqual(['a', 'b']);
    watcher.close();
  });

  it('never watches more circles than one connection allows', async () => {
    const { watcher, feeds } = ringer(Array.from({ length: 40 }, (_, index) => 'g' + index));
    await watcher.check();
    expect(feeds[0].ids.size).toBe(32);
    watcher.close();
  });
});

describe('Call API and labels', () => {
  const session = {
    identity: undefined,
    /** Return a synthetic access token. */
    access: async () => 'member-token',
  };

  it('sends authenticated requests, retry keys and reads problem codes', async () => {
    const send = vi.fn(async (_url: string | URL | Request, init?: RequestInit) =>
      init?.method === 'GET'
        ? Response.json({ code: 'NO_ACTIVE_CALL' }, { status: 404 })
        : Response.json({ code: 'CALL_FULL' }, { status: 409 }));
    const api = createCallApi({ origin: 'https://api.test', groupId: 'g1', session, fetch: send });

    expect(await api.active()).toBeUndefined();
    await expect(api.join('c1')).rejects.toMatchObject({ status: 409, code: 'CALL_FULL' });
    expect(send).toHaveBeenLastCalledWith('https://api.test/v1/groups/g1/calls/c1/join', expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: 'Bearer member-token',
        'Idempotency-Key': expect.stringMatching(/^.{16,}$/),
      }),
    }));

    await expect(api.start('audio')).rejects.toMatchObject({ status: 409, code: 'CALL_FULL' });
    expect(send).toHaveBeenLastCalledWith('https://api.test/v1/groups/g1/calls', expect.objectContaining({
      body: JSON.stringify({ mode: 'audio' }),
    }));

    await expect(api.start('video', 'ben')).rejects.toMatchObject({ status: 409, code: 'CALL_FULL' });
    expect(send).toHaveBeenLastCalledWith('https://api.test/v1/groups/g1/calls', expect.objectContaining({
      body: JSON.stringify({ mode: 'video', calleeId: 'ben' }),
    }));
  });

  it('never shows a raw user id as a name', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const members = [{ userId: id, role: 'owner', displayName: id }, { userId: 'b', role: 'member' }];

    expect(memberName(members, id)).toBe('Circle owner');
    expect(memberName(members, 'b')).toBe('Member 2');
    expect(memberName(members, 'gone')).toBe('Member');
  });

  it('renders nothing before the browser effect creates a controller', () => {
    const props = { api: setup().api, createRoom: vi.fn(), members: [], selfId: '', version: 0 };

    expect(renderToStaticMarkup(createElement(Calls, props))).toBe('');
  });
});
