import { SharingController, type LocationBridge, type Position } from '../packages/location-ui/sharing.js';
import { expect, it, vi } from 'vitest';
import { LocationClient } from '../packages/location-ui/client';
import type { MemberSessionAccess } from '../packages/member-ui/session';

const group = '00000000-0000-4000-8000-000000000003';
const share = '00000000-0000-4000-8000-000000000004';
function session(): MemberSessionAccess {
  return { identity: { userId: 'member', sessionId: 'login', email: 'member@example.test', expiresAt: 2000000000000 },
    access: vi.fn(async () => 'signed-in-fixture') };
}

it('does not call the API until requested and refuses demo credentials', async () => {
  const owner = session();
  const fetcher = vi.fn<typeof fetch>();
  const client = new LocationClient(group, '', owner, fetcher);
  expect(fetcher).not.toHaveBeenCalled();
  vi.mocked(owner.access).mockResolvedValue('local-1');
  await expect(client.read()).rejects.toThrow('signed-in');
  expect(fetcher).not.toHaveBeenCalled();
});

it('calls the browser fetch transport without binding the LocationClient as its receiver', async () => {
  const fetcher = vi.fn(function (this: unknown) {
    if (this !== undefined) throw new TypeError('Illegal invocation');
    return Promise.resolve(Response.json({ shares: [], pins: [] }));
  });
  const client = new LocationClient(group, '', session(), fetcher);
  await expect(client.read()).resolves.toEqual({ shares: [], pins: [] });
});

it('does not send a credential acquired after logout or account replacement', async () => {
  const owner = session();
  let finish!: (token: string) => void;
  vi.mocked(owner.access).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const fetcher = vi.fn<typeof fetch>();
  const client = new LocationClient(group, '', owner, fetcher);
  const pending = client.read();
  owner.identity = undefined;
  finish('late-fixture-token');
  await expect(pending).rejects.toThrow('signed-in');
  expect(fetcher).not.toHaveBeenCalled();
});

it('reuses the admission idempotency key after an uncertain network outcome', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce(Response.json({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() }));
  const client = new LocationClient(group, 'https://gateway.example.test', session(), fetcher);
  await expect(client.start(group, 60)).rejects.toThrow();
  await client.start(group, 60);
  const first = new Headers(fetcher.mock.calls[0][1]?.headers).get('Idempotency-Key');
  expect(first).toBeTruthy();
  expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('Idempotency-Key')).toBe(first);
});

it('sends explicit arrival consent and GPS accuracy, and revokes consent without stopping the share', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: share,
      endsAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  );
  const client = new LocationClient(group, '', session(), fetcher);

  await client.start(group, 120, { pinId: share, consent: true });
  const startBody = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(startBody.arrivalAlert).toEqual({ pinId: share, consent: true });

  await client.point(group, share, {
    latitude: 0,
    longitude: 0,
    timestamp: Date.now(),
    accuracyMeters: 50,
  });
  const pointBody = JSON.parse(String(fetcher.mock.calls[1][1]?.body));
  expect(pointBody.accuracyMeters).toBe(50);

  await client.revokeArrivalAlert(group, share);
  expect(fetcher.mock.calls[2][1]?.method).toBe('DELETE');
  expect(fetcher.mock.calls[2][0]).toContain('/shares/' + share + '/arrival-alert');
});

it('does not send GPS accuracy for an ordinary timed share', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  const client = new LocationClient(group, '', session(), fetcher);

  await client.point(group, share, {
    latitude: 0,
    longitude: 0,
    timestamp: Date.now(),
    accuracyMeters: 12,
  });

  const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(body).not.toHaveProperty('accuracyMeters');
});

it('aborts in-flight point writes before server cancellation and permits cancellation after closing', async () => {
  let pointSignal: AbortSignal | undefined;
  const fetcher = vi.fn<typeof fetch>(async (_url: string | URL | Request, options?: RequestInit) => {
    if (options?.method === 'PUT') {
      pointSignal = options.signal as AbortSignal;
      return await new Promise<Response>((_resolve, reject) => {
        pointSignal!.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    }
    expect(pointSignal?.aborted).toBe(true);
    return new Response(null, { status: 204 });
  });
  const client = new LocationClient(group, '', session(), fetcher);
  const point = client.point(group, share, { latitude: 10, longitude: 20, timestamp: Date.now() }).catch(error => error);
  await vi.waitFor(() => expect(pointSignal).toBeDefined());
  client.close();
  await client.stop(group, share);
  expect(await point).toBeInstanceOf(Error);
  expect(fetcher.mock.calls[1][1]?.method).toBe('DELETE');
});

it('fails closed on denied snapshots and rejects insecure nonlocal endpoints', async () => {
  expect(() => new LocationClient(group, 'http://example.test', session())).toThrow('secure');
  const client = new LocationClient(group, '', session(), vi.fn(async () => new Response(null, { status: 403 })));
  await expect(client.read()).rejects.toMatchObject({ status: 403 });
});

it('keeps sharing through a lost point and stops only when the server refuses it', async () => {
  let send!: (point: Position) => Promise<void>;
  const bridge: LocationBridge = {
    available: async () => true,
    permission: async () => true,
    requestPermission: async () => true,
    start: async (_background, onPoint) => {
      send = onPoint;
    },
    stop: async () => {},
  };
  const point = vi.fn()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockRejectedValueOnce(Object.assign(new Error('Busy'), { status: 503 }))
    .mockRejectedValueOnce(Object.assign(new Error('Refused'), { status: 403 }));
  const controller = new SharingController(
    bridge,
    { start: async () => ({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() }), point, stop: async () => {} },
    true,
  );
  await controller.start(group, 60, false, true);
  const fix = () => send({ latitude: 10, longitude: 20, timestamp: Date.now() });

  await fix();
  await fix();
  expect(controller.state).toBe('sharing');

  await fix();
  expect(controller.state).toBe('stopped');
});
