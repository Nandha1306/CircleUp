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
  const fetcher = vi.fn();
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
  const fetcher = vi.fn();
  const client = new LocationClient(group, '', owner, fetcher);
  const pending = client.read();
  owner.identity = undefined;
  finish('late-fixture-token');
  await expect(pending).rejects.toThrow('signed-in');
  expect(fetcher).not.toHaveBeenCalled();
});

it('reuses the admission idempotency key after an uncertain network outcome', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce(Response.json({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() }));
  const client = new LocationClient(group, 'https://gateway.example.test', session(), fetcher);
  await expect(client.start(group, 60)).rejects.toThrow();
  await client.start(group, 60);
  const first = new Headers(fetcher.mock.calls[0][1].headers).get('Idempotency-Key');
  expect(first).toBeTruthy();
  expect(new Headers(fetcher.mock.calls[1][1].headers).get('Idempotency-Key')).toBe(first);
});

it('aborts in-flight point writes before server cancellation and permits cancellation after closing', async () => {
  let pointSignal: AbortSignal | undefined;
  const fetcher = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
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
