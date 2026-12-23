import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createCallApi } from '../packages/calls-ui/api';
import { Calls, memberName } from '../packages/calls-ui/Calls';
import { CallController } from '../packages/calls-ui/controller';
import { CallError, type Call, type CallApi, type CallRoom, type RoomEvents } from '../packages/calls-ui/model';

const live: Call = { id: 'c1', mode: 'video', status: 'ringing', expiresAt: '2030-01-01T00:00:00Z' };

/** Build a controller over a fake API and fake rooms that record what happens. */
function setup(overrides: Partial<CallApi> = {}, device: Partial<CallRoom> = {}) {
  let current: Call | undefined;
  let grants = 0;
  const rooms: (CallRoom & { events: RoomEvents; tokens: string[] })[] = [];
  const api = {
    active: vi.fn(async () => current),
    start: vi.fn(async () => (current = live)),
    join: vi.fn(async () => ({ signalingUrl: 'ws://test', token: 'secret-token-' + ++grants, expiresAt: '' })),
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

  it('hides the banner for a dismissed call but not for the next one', async () => {
    const { controller, server } = setup();
    server(live);
    await controller.refresh();
    controller.dismiss();
    expect(controller.getState().dismissed).toBe(true);
    server({ ...live, id: 'c2' });
    await controller.refresh();
    expect(controller.getState().dismissed).toBe(false);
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
