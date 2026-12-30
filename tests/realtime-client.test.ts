import { randomUUID } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { RealtimeClient, type SocketTransport } from '../packages/realtime-client/client.js';
import { createWebClient } from '../packages/realtime-client/web.js';
import { createNativeClient } from '../packages/realtime-client/native.js';

it('sets the Android origin header only for the default native socket', async () => {
  const constructed: unknown[][] = [];
  class TestSocket {
    onopen = null;
    onclose = null;
    onerror = null;
    onmessage = null;
    constructor(...args: unknown[]) { constructed.push(args); }
    send() {}
    close() {}
  }
  vi.stubGlobal('WebSocket', TestSocket);
  const options = {
    actorKey: 'fixture', apiOrigin: 'https://example.org',
    socketUrl: 'wss://example.org/v1/realtime/socket', token: async () => 'fixture',
    fetch: vi.fn(async () => new Response(JSON.stringify({ ticket: 'b'.repeat(43) }), { status: 201 })),
    snapshot: async () => ({}), apply: () => {}, clear: () => {},
  };
  const native = createNativeClient(options);
  const web = createWebClient(options);
  try {
    native.connect();
    await vi.waitFor(() => expect(constructed).toHaveLength(1));
    web.connect();
    await vi.waitFor(() => expect(constructed).toHaveLength(2));
    expect(constructed[0]).toEqual([options.socketUrl, undefined, { headers: { origin: '' } }]);
    expect(constructed[1]).toEqual([options.socketUrl]);
    const socket = vi.fn(() => new TestSocket());
    const custom = createNativeClient({ ...options, socket });
    custom.connect();
    await vi.waitFor(() => expect(socket).toHaveBeenCalledWith(options.socketUrl));
    custom.close();
  } finally {
    native.close();
    web.close();
    vi.unstubAllGlobals();
  }
});

/** Controlled transport fixture; real socket interoperability is verified separately. */
function setup(snapshot = vi.fn(async () => ({ value: 1 }))) {
  const sockets: (SocketTransport & { sent: object[] })[] = [];
  const apply = vi.fn();
  const clear = vi.fn();
  const chat = vi.fn();
  const state = vi.fn();
  const ticket = vi.fn(async () => 'a'.repeat(43));

  const client = new RealtimeClient({
    actorKey: 'fixture-user/session',
    socketUrl: 'ws://127.0.0.1/v1/realtime/socket',
    ticket,
    snapshot,
    apply,
    clear,
    chat,
    state,
    retryMs: 20,
    socket: () => {
      const socket = {
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        sent: [],
        send(body: string) {
          this.sent.push(JSON.parse(body));
        },
        close: vi.fn(),
      } as SocketTransport & { sent: object[] };

      sockets.push(socket);
      return socket;
    },
  });

  const group = randomUUID();
  const generation = randomUUID();
  const cursor = (n: number) => `${group}/${generation}/${n}`;
  const receive = (value: object) => sockets.at(-1)!.onmessage!({ data: JSON.stringify(value) });
  return { client, sockets, apply, clear, chat, state, snapshot, ticket, group, cursor, receive };
}

afterEach(() => vi.useRealTimers());

describe('shared reconnect client', () => {
  it('rejects plaintext non-loopback credentials and sockets', () => {
    expect(
      () =>
        new RealtimeClient({
          actorKey: 'fixture',
          socketUrl: 'ws://api.example.test/v1/realtime/socket',
          ticket: async () => 'a'.repeat(43),
          snapshot: async () => ({}),
          apply: () => {},
          clear: () => {},
          socket: () => {
            throw new Error('not reached');
          },
        }),
    ).toThrow('Plaintext');

    expect(() =>
      createWebClient({
        actorKey: 'fixture',
        apiOrigin: 'http://api.example.test',
        socketUrl: 'wss://api.example.test/v1/realtime/socket',
        token: async () => 'fixture',
        snapshot: async () => ({}),
        apply: () => {},
        clear: () => {},
      }),
    ).toThrow('Plaintext');
  });

  it('loads an initial snapshot, coalesces invalidations and advances only after application', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[0].sent[1]).toEqual({ type: 'subscribe', groupId: f.group });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    f.receive({ type: 'ready', groupId: f.group, cursor: f.cursor(0) });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.apply).toHaveBeenCalledWith(f.group, { value: 1 });

    f.receive({
      type: 'event',
      groupId: f.group,
      cursor: f.cursor(1),
      id: randomUUID(),
      kind: 'snapshot.changed',
    });

    await vi.advanceTimersByTimeAsync(0);

    f.receive({
      type: 'event',
      groupId: f.group,
      cursor: f.cursor(1),
      id: randomUUID(),
      kind: 'snapshot.changed',
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(f.snapshot).toHaveBeenCalledTimes(2);
    expect(f.state).toHaveBeenLastCalledWith('live');
    f.sockets[0].onclose!();
    await vi.advanceTimersByTimeAsync(30);
    expect(f.ticket).toHaveBeenCalledTimes(2);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[1].sent[1]).toMatchObject({ cursor: f.cursor(1) });
    f.client.close();
  });

  it('reports a chat message without a snapshot, unless another change is waiting too', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    f.receive({ type: 'resync_required', groupId: f.group, cursor: f.cursor(0), code: 'SNAPSHOT_REQUIRED' });
    f.receive({ type: 'ready', groupId: f.group, cursor: f.cursor(0) });
    await vi.advanceTimersByTimeAsync(0);

    const event = (sequence: number, kind: string) =>
      f.receive({ type: 'event', groupId: f.group, cursor: f.cursor(sequence), id: randomUUID(), kind });

    event(1, 'chat.changed');
    await vi.advanceTimersByTimeAsync(0);
    expect(f.chat).toHaveBeenCalledExactlyOnceWith(f.group);
    expect(f.snapshot).toHaveBeenCalledTimes(1);

    // The first event is being loaded, so the next two wait together as one.
    event(2, 'snapshot.changed');
    event(3, 'membership.changed');
    event(4, 'chat.changed');
    await vi.advanceTimersByTimeAsync(0);
    expect(f.snapshot).toHaveBeenCalledTimes(3);
    expect(f.chat).toHaveBeenCalledTimes(1);

    // The chat message moved the bookmark, so a reconnect continues after it.
    f.sockets[0].onclose!();
    await vi.advanceTimersByTimeAsync(30);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[1].sent[1]).toMatchObject({ cursor: f.cursor(4) });
    f.client.close();
  });

  it('does not apply stale snapshot data after unsubscribe or logout', async () => {
    vi.useFakeTimers();
    let resolve!: (value: { value: number }) => void;

    const f = setup(
      vi.fn(
        () =>
          new Promise(done => {
            resolve = done;
          }),
      ),
    );

    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    f.client.unsubscribe(f.group);
    resolve({ value: 99 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.apply).not.toHaveBeenCalled();
    f.client.close();
  });

  it('admits many subscriptions one at a time rather than overflowing server input limits', async () => {
    vi.useFakeTimers();
    const f = setup();
    const groups = Array.from({ length: 12 }, () => randomUUID());
    for (const group of groups) f.client.subscribe(group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[0].sent.filter(v => 'type' in v && v.type === 'subscribe')).toHaveLength(1);

    for (const group of groups) {
      const cursor = `${group}/${randomUUID()}/0`;
      f.receive({ type: 'resync_required', groupId: group, cursor, code: 'SNAPSHOT_REQUIRED' });
      f.receive({ type: 'ready', groupId: group, cursor });
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(f.sockets[0].sent.filter(v => 'type' in v && v.type === 'subscribe')).toHaveLength(12);
    expect(f.state).toHaveBeenLastCalledWith('live');
    f.sockets[0].onclose!();
    await vi.advanceTimersByTimeAsync(30);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    const first = f.sockets[1].sent[1] as { groupId: string; cursor: string };
    f.receive({ type: 'ready', groupId: first.groupId, cursor: first.cursor });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state).toHaveBeenLastCalledWith('subscribing');
    f.client.close();
  });

  it('clears state and stops reconnecting after an authorization denial', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    f.receive({ type: 'error', code: 'SUBSCRIPTION_DENIED' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.ticket).toHaveBeenCalledTimes(1);
    expect(f.clear).toHaveBeenCalledWith(f.group);
    expect(f.state).toHaveBeenLastCalledWith('denied');
    f.client.close();
  });

  it('keeps the circle open and reconnects when the access token runs out', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);

    // Twice in a row: a long call outlives several tokens.
    for (const index of [0, 1]) {
      f.sockets[index].onopen!();
      f.receive({ type: 'authenticated' });
      f.receive({ type: 'error', code: 'INVALID_SESSION' });
      // The first new ticket can still be refused while the old token looks valid to the app.
      f.ticket.mockRejectedValueOnce(Object.assign(new Error('Expired'), { status: 401 }));
      await vi.advanceTimersByTimeAsync(100);
      expect(f.sockets).toHaveLength(index + 2);
    }

    expect(f.clear).not.toHaveBeenCalled();
    expect(f.state).not.toHaveBeenCalledWith('denied');
    f.client.close();
  });

  it('closes the circle when the ended session gets no new ticket', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    f.receive({ type: 'error', code: 'INVALID_SESSION' });
    f.ticket.mockRejectedValue(Object.assign(new Error('Signed out'), { status: 401 }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.ticket).toHaveBeenCalledTimes(3);
    expect(f.clear).toHaveBeenCalledWith(f.group);
    expect(f.state).toHaveBeenLastCalledWith('denied');
    f.client.close();
  });

  it('detects a silent half-open connection while heartbeats keep a healthy idle one alive', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });
    await vi.advanceTimersByTimeAsync(20_000);
    f.receive({ type: 'heartbeat' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.ticket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5100);
    expect(f.ticket).toHaveBeenCalledTimes(2);
    f.client.close();
  });

  it('resets an unexpected sequence gap rather than inventing successful replay', async () => {
    vi.useFakeTimers();
    const f = setup();
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    await vi.advanceTimersByTimeAsync(0);

    f.receive({
      type: 'event',
      groupId: f.group,
      cursor: f.cursor(5),
      id: randomUUID(),
      kind: 'snapshot.changed',
    });

    await vi.advanceTimersByTimeAsync(30);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[1].sent[1]).toEqual({ type: 'subscribe', groupId: f.group });
    f.client.close();
  });

  it('does not advance a bookmark after snapshot failure and obtains another ticket', async () => {
    vi.useFakeTimers();

    const f = setup(
      vi.fn(async () => {
        throw new Error('snapshot unavailable');
      }),
    );

    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(8),
      code: 'SNAPSHOT_REQUIRED',
    });

    await vi.advanceTimersByTimeAsync(30);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[1].sent[1]).toEqual({ type: 'subscribe', groupId: f.group });
    expect(f.apply).not.toHaveBeenCalled();
    f.client.close();
  });

  it('times out a hanging snapshot and cancels its signal', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;

    const f = setup(
      vi.fn((_group?: string, input?: AbortSignal) => {
        signal = input;
        return new Promise<{ value: number }>(() => {});
      }),
    );

    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    await vi.advanceTimersByTimeAsync(5001);
    expect(signal?.aborted).toBe(true);
    expect(f.apply).not.toHaveBeenCalled();
    f.client.close();
  });

  it('cannot apply data after account disposal even if the loader ignores abort', async () => {
    vi.useFakeTimers();
    let resolve!: (value: { value: number }) => void;

    const f = setup(
      vi.fn(
        () =>
          new Promise(done => {
            resolve = done;
          }),
      ),
    );

    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    f.client.close();
    resolve({ value: 99 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.apply).not.toHaveBeenCalled();
    expect(f.clear).toHaveBeenCalledWith(f.group);
  });

  it('coalesces queued invalidations while loading, then applies the highest contiguous cursor', async () => {
    vi.useFakeTimers();
    let resolve!: (value: { value: number }) => void;
    const snapshot = vi.fn(() => Promise.resolve({ value: 2 }));

    snapshot.mockImplementationOnce(
      () =>
        new Promise(done => {
          resolve = done;
        }),
    );

    const f = setup(snapshot);
    f.client.subscribe(f.group);
    f.client.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.sockets[0].onopen!();
    f.receive({ type: 'authenticated' });

    f.receive({
      type: 'resync_required',
      groupId: f.group,
      cursor: f.cursor(0),
      code: 'SNAPSHOT_REQUIRED',
    });

    f.receive({ type: 'ready', groupId: f.group, cursor: f.cursor(0) });
    for (let n = 1; n <= 5; n++)
      f.receive({
        type: 'event',
        groupId: f.group,
        cursor: f.cursor(n),
        id: randomUUID(),
        kind: 'snapshot.changed',
      });
    resolve({ value: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.snapshot).toHaveBeenCalledTimes(2);
    f.sockets[0].onclose!();
    await vi.advanceTimersByTimeAsync(30);
    f.sockets[1].onopen!();
    f.receive({ type: 'authenticated' });
    expect(f.sockets[1].sent[1]).toMatchObject({ cursor: f.cursor(5) });
    f.client.close();
  });

  it.each([
    ['web', createWebClient],
    ['mobile', createNativeClient],
  ] as const)('uses %s request context without cookies', async (context, factory) => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ ticket: 'b'.repeat(43) }), { status: 201 }),
    ) as unknown as typeof globalThis.fetch;

    const client = factory({
      actorKey: 'actor/session',
      apiOrigin: 'https://localhost',
      socketUrl: 'wss://localhost/v1/realtime/socket',
      token: async () => 'fixture',
      fetch,
      snapshot: async () => ({}),
      apply: () => {},
      clear: () => {},
      socket: () => ({
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send: () => {},
        close: () => {},
      }),
    });

    client.connect();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fetch).toHaveBeenCalledWith(
      'https://localhost/v1/realtime/tickets',
      expect.objectContaining({
        credentials: 'omit',
        headers: { Authorization: 'Bearer fixture', 'X-CircleUp-Client': context },
      }),
    );

    client.close();
  });
});
