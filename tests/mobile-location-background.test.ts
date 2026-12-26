import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundDelivery, type BackgroundPorts } from '../apps/mobile/features/location/background';
import { createShareTransport, locationGateway, type ShareTransport, type StoredShare } from '../apps/mobile/features/location/transport';

const group = '00000000-0000-4000-8000-000000000003';
const id = '00000000-0000-4000-8000-000000000004';
const endpoint = 'https://gateway.example.org/v1';
function fixture() {
  const now = Date.now();
  let record: StoredShare | undefined = {
    group, id, gateway: endpoint, startedAt: now, endsAt: now + 60_000,
    token: 'test-access-token-not-a-real-session', tokenExpiresAt: now + 120_000,
    sequence: 0, background: true,
  };
  const ports: BackgroundPorts = {
    read: vi.fn(async () => record),
    write: vi.fn(async share => { record = share; }),
    clear: vi.fn(async expected => { if (!expected || record?.id === expected) record = undefined; }),
    permission: vi.fn(async () => true), stopNative: vi.fn(async () => {}),
  };
  const transport: Pick<ShareTransport, 'create' | 'point' | 'stop'> = {
    create: vi.fn(), point: vi.fn(async () => {}), stop: vi.fn(async () => {}),
  };
  return {now, ports, transport, delivery: new BackgroundDelivery(ports, transport, () => now),
    point: {latitude: 10, longitude: 20, timestamp: now}, record: () => record,
    change: (patch: Partial<StoredShare>) => { record = {...record!, ...patch}; }};
}
afterEach(() => vi.unstubAllGlobals());

describe('A06 headless delivery', () => {
  it('persists only share metadata/sequence before emitting a point', async () => {
    const t = fixture(); await t.delivery.deliver(t.point);
    expect(t.record()?.sequence).toBe(1);
    const stored = JSON.stringify(t.record());
    expect(stored).not.toContain('latitude'); expect(stored).not.toContain('longitude');
    expect(t.transport.point).toHaveBeenCalledWith(expect.objectContaining({sequence: 1}), t.point, expect.any(AbortSignal));
  });
  it.each(['permission', 'expired', 'token', 'consent'] as const)('stops and clears on %s withdrawal', async reason => {
    const t = fixture();
    if (reason === 'permission') vi.mocked(t.ports.permission).mockResolvedValue(false);
    if (reason === 'expired') t.change({endsAt: t.now - 1});
    if (reason === 'token') t.change({tokenExpiresAt: t.now - 1});
    if (reason === 'consent') t.change({background: false});
    await t.delivery.deliver(t.point);
    expect(t.transport.point).not.toHaveBeenCalled(); expect(t.ports.stopNative).toHaveBeenCalled(); expect(t.record()).toBeUndefined();
  });
  it('drops stale coordinates and coordinates captured before consent', async () => {
    const t = fixture(); await t.delivery.deliver({...t.point, timestamp: t.now - 1});
    await t.delivery.deliver({...t.point, latitude: 100});
    expect(t.transport.point).not.toHaveBeenCalled();
  });
  it('clears local consent and stops collection while server stop is offline', async () => {
    const t = fixture(); vi.mocked(t.transport.stop).mockRejectedValueOnce(new Error('Offline'));
    await expect(t.delivery.stop()).rejects.toThrow('Server stop');
    expect(t.record()).toBeUndefined(); expect(t.ports.stopNative).toHaveBeenCalled();
    await t.delivery.deliver(t.point); expect(t.transport.point).not.toHaveBeenCalled();
    await t.delivery.stop(); expect(t.transport.stop).toHaveBeenCalledTimes(2);
  });
  it('stops collection even when SecureStore reads and deletes fail', async () => {
    const t = fixture(); vi.mocked(t.ports.read).mockRejectedValue(new Error('Vault failure'));
    vi.mocked(t.ports.clear).mockRejectedValue(new Error('Vault failure'));
    await expect(t.delivery.stop()).rejects.toThrow('local cleanup'); expect(t.ports.stopNative).toHaveBeenCalled();
  });
  it('a late permission result after stop cannot publish or rewrite consent', async () => {
    const t = fixture(); let grant!: (allowed: boolean) => void;
    vi.mocked(t.ports.permission).mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
    const pending = t.delivery.deliver(t.point); await vi.waitFor(() => expect(t.ports.permission).toHaveBeenCalled());
    await t.delivery.stop(); grant(true); await pending;
    expect(t.transport.point).not.toHaveBeenCalled(); expect(t.record()).toBeUndefined();
  });
  it('drops concurrent batch work instead of persisting a coordinate queue', async () => {
    const t = fixture(); let finish!: () => void;
    vi.mocked(t.transport.point).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = t.delivery.deliver(t.point); await vi.waitFor(() => expect(t.transport.point).toHaveBeenCalled());
    await t.delivery.deliver(t.point); expect(t.transport.point).toHaveBeenCalledTimes(1); finish(); await pending;
  });
});

describe('A06 HTTPS contract transport', () => {
  it('rejects demo/local/unapproved configuration', () => {
    expect(locationGateway('mock', endpoint, '1')).toBeUndefined();
    expect(locationGateway('gateway', endpoint, '0')).toBeUndefined();
    for (const value of ['http://example.org/v1', 'https://localhost/v1', 'https://user:secret@example.org/v1']) {
      expect(locationGateway('gateway', value, '1')).toBeUndefined();
    }
  });
  it('uses the Pavi share/point/stop contract with exact sequence and capturedAt fields', async () => {
    const t = fixture();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({id, endsAt: new Date(t.now + 60_000).toISOString()}), {status: 201}))
      .mockResolvedValueOnce(new Response(null, {status: 204})).mockResolvedValueOnce(new Response(null, {status: 204}));
    const api = createShareTransport(endpoint, fetcher);
    await api.create(group, 60, {token: t.record()!.token, expiresAt: t.now + 120_000}, 'stable-location-request-key');
    await api.point(t.record()!, t.point, new AbortController().signal); await api.stop(t.record()!);
    expect(fetcher.mock.calls[0][0]).toBe(`${endpoint}/groups/${group}/location/shares`);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({'Idempotency-Key': 'stable-location-request-key'});
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({latitude: 10, longitude: 20, capturedAt: new Date(t.now).toISOString(), sequence: 0});
    expect(fetcher.mock.calls[2][1]?.method).toBe('DELETE');
    expect(fetcher.mock.calls[1][1]).toMatchObject({redirect: 'error', credentials: 'omit', cache: 'no-store'});
  });
  it('never forwards a stored token to a different configured gateway', async () => {
    const t = fixture(), fetcher = vi.fn<typeof fetch>();
    const api = createShareTransport('https://other.example.org/v1', fetcher);
    await expect(api.point(t.record()!, t.point, new AbortController().signal)).rejects.toThrow('gateway changed');
    await expect(api.stop(t.record()!)).rejects.toThrow('gateway changed'); expect(fetcher).not.toHaveBeenCalled();
  });
});
