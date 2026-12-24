import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SharingController,
  type LocationBridge,
  type ShareApi,
  type Position,
} from '../apps/mobile/features/location/controller';

const group = '00000000-0000-4000-8000-000000000003',
  share = '00000000-0000-4000-8000-000000000004';

function setup(verified = true) {
  let now = Date.now(),
    emit!: (point: Position) => Promise<void>;

  const bridge: LocationBridge = {
    available: vi.fn(async () => true),
    permission: vi.fn(async () => true),
    requestPermission: vi.fn(async () => true),
    start: vi.fn(async (_background, onPoint) => {
      emit = onPoint;
    }),
    stop: vi.fn(async () => {}),
  };

  const api: ShareApi = {
    start: vi.fn(async () => ({ id: share, endsAt: new Date(now + 60000).toISOString() })),
    point: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  };

  return {
    bridge,
    api,
    controller: new SharingController(bridge, api, verified, () => now),
    point: () => emit({ latitude: 10, longitude: 20, timestamp: now }),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('A06 sharing safety boundary', () => {
  it('never requests permissions or collects against an unverified/demo gateway', async () => {
    const t = setup(false);
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow('Verified');
    expect(t.bridge.requestPermission).not.toHaveBeenCalled();
    expect(t.bridge.start).not.toHaveBeenCalled();
  });

  it('requires explicit consent and server admission before collecting', async () => {
    const t = setup();
    await expect(t.controller.start(group, 60, false, false)).rejects.toThrow();
    vi.mocked(t.api.start).mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow();
    expect(t.bridge.start).not.toHaveBeenCalled();
  });

  it('permission withdrawal stops collection before any further point is sent', async () => {
    const t = setup();
    await t.controller.start(group, 60, true, true);
    await t.point();
    expect(t.api.point).toHaveBeenCalledTimes(1);
    vi.mocked(t.bridge.permission).mockResolvedValue(false);
    await t.point();
    expect(t.bridge.stop).toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
    await t.point();
    expect(t.api.point).toHaveBeenCalledTimes(1);
  });

  it('stops foreground-only sharing on background and preserves explicit background opt-in', async () => {
    const t = setup();
    await t.controller.start(group, 60, false, true);
    await t.controller.backgrounded();
    expect(t.controller.state).toBe('stopped');
    const b = setup();
    await b.controller.start(group, 60, true, true);
    await b.controller.backgrounded();
    expect(b.controller.state).toBe('sharing');
    await b.controller.stop();
  });

  it('stops locally while offline and retries server cancellation without resuming collection', async () => {
    const t = setup();
    await t.controller.start(group, 60, true, true);
    vi.mocked(t.api.stop).mockRejectedValueOnce(new Error('Offline'));
    await t.controller.stop();
    expect(t.controller.state).toBe('stop-pending');
    await t.point();
    expect(t.api.point).not.toHaveBeenCalled();
    await t.controller.stop();
    expect(t.controller.state).toBe('stopped');
  });

  it('late share creation after stop cannot start collection', async () => {
    const t = setup();
    let finish!: (share: { id: string; endsAt: string }) => void;

    vi.mocked(t.api.start).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const pending = t.controller.start(group, 60, false, true);
    await vi.waitFor(() => expect(t.api.start).toHaveBeenCalled());
    await t.controller.stop();
    finish({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() });
    await pending;
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });

  it('native stop failure remains visible and can be retried without further sends', async () => {
    const t = setup();
    await t.controller.start(group, 60, false, true);
    vi.mocked(t.bridge.stop).mockRejectedValueOnce(new Error('Native stop failed'));
    await t.controller.stop();
    expect(t.controller.state).toBe('stop-pending');
    await t.point();
    expect(t.api.point).not.toHaveBeenCalled();
    await t.controller.stop();
    expect(t.controller.state).toBe('stopped');
  });

  it('invalid admitted lifetime is cancelled before native collection', async () => {
    const t = setup();
    vi.mocked(t.api.start).mockResolvedValueOnce({ id: share, endsAt: 'invalid' });
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow('Invalid');
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });

  it('backgrounding during foreground admission cannot start collection', async () => {
    const t = setup();
    let finish!: (value: { id: string; endsAt: string }) => void;

    vi.mocked(t.api.start).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const pending = t.controller.start(group, 60, false, true);
    await vi.waitFor(() => expect(t.api.start).toHaveBeenCalled());
    await t.controller.backgrounded();
    finish({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() });
    await pending;
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });
});
