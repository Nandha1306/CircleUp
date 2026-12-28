import { afterEach, expect, it, vi } from 'vitest';
import { browserLocationBridge } from '../apps/web/location-bridge';
import { SharingController, type ShareApi } from '../packages/location-ui/sharing';

type WatchCallbacks = {
  success: PositionCallback;
  failure: PositionErrorCallback;
};

function setup(permission: PermissionState = 'prompt', failure = vi.fn()) {
  const callbacks: WatchCallbacks[] = [];
  const permissions = { query: vi.fn(async () => ({ state: permission })) };
  const geolocation = {
    watchPosition: vi.fn((success: PositionCallback, failure?: PositionErrorCallback) => {
      callbacks.push({ success, failure: failure! });
      return callbacks.length;
    }),
    getCurrentPosition: vi.fn((success: PositionCallback, failure?: PositionErrorCallback) => {
      if (permission === 'denied') {
        failure?.({ code: 1, message: 'denied' } as GeolocationPositionError);
      } else {
        success({ coords: { latitude: 12, longitude: 34 }, timestamp: Date.now() } as GeolocationPosition);
      }
    }),
    clearWatch: vi.fn(),
  } as unknown as Geolocation;
  vi.stubGlobal('window', { isSecureContext: true });
  vi.stubGlobal('navigator', { permissions, geolocation });
  const onFailure = failure;
  return { bridge: browserLocationBridge(onFailure), callbacks, permissions, geolocation, onFailure };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('does not request permission or start a watch while checking availability', async () => {
  const test = setup();
  expect(await test.bridge.available()).toBe(true);
  expect(test.permissions.query).not.toHaveBeenCalled();
  expect(test.geolocation.watchPosition).not.toHaveBeenCalled();
});

it('reports denied permission without starting location collection', async () => {
  const test = setup('denied');
  expect(await test.bridge.requestPermission(false)).toBe(false);
  expect(test.geolocation.watchPosition).not.toHaveBeenCalled();
});

it('resolves a prompt through a real fix before collection starts', async () => {
  const test = setup('prompt');
  await expect(test.bridge.requestPermission(false)).resolves.toBe(true);
  expect(test.geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
  expect(test.geolocation.watchPosition).not.toHaveBeenCalled();
});

it('waits for and sends the first fix before start resolves', async () => {
  const test = setup();
  const onPoint = vi.fn(async () => {});
  let started = false;
  const start = test.bridge.start(false, onPoint).then(() => { started = true; });
  await vi.waitFor(() => expect(test.callbacks).toHaveLength(1));
  expect(started).toBe(false);
  test.callbacks[0].success({ coords: { latitude: 12, longitude: 34 } } as GeolocationPosition);
  await start;
  expect(onPoint).toHaveBeenCalledWith(expect.objectContaining({ latitude: 12, longitude: 34 }));
});

it('refreshes a stationary browser location while sharing remains active', async () => {
  vi.useFakeTimers();
  const test = setup('granted');
  const onPoint = vi.fn(async () => {});
  const start = test.bridge.start(false, onPoint);
  await vi.waitFor(() => expect(test.callbacks).toHaveLength(1));
  test.callbacks[0].success({ coords: { latitude: 12, longitude: 34 }, timestamp: Date.now() } as GeolocationPosition);
  await start;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(test.geolocation.getCurrentPosition).toHaveBeenCalled();
  expect(onPoint).toHaveBeenCalledTimes(2);
  await test.bridge.stop();
});

it('clears a pending watch on stop and ignores late fixes', async () => {
  const test = setup();
  const onPoint = vi.fn(async () => {});
  const pendingStart = test.bridge.start(false, onPoint);
  await vi.waitFor(() => expect(test.callbacks).toHaveLength(1));
  const startResult = expect(pendingStart).rejects.toThrow('stopped');
  await test.bridge.stop();
  await startResult;
  test.callbacks[0].success({ coords: { latitude: 1, longitude: 2 } } as GeolocationPosition);
  expect(test.geolocation.clearWatch).toHaveBeenCalledWith(1);
  expect(onPoint).not.toHaveBeenCalled();
  expect(test.onFailure).not.toHaveBeenCalled();
});

it('distinguishes denied permission and times out without provider details', async () => {
  const denied = setup();
  const deniedStart = denied.bridge.start(false, vi.fn(async () => {}));
  await vi.waitFor(() => expect(denied.callbacks).toHaveLength(1));
  denied.callbacks[0].failure({ code: 1, message: 'sensitive provider detail' } as GeolocationPositionError);
  await expect(deniedStart).rejects.toThrow('permission is required');
  await denied.bridge.stop();

  const timeout = setup();
  vi.useFakeTimers();
  const timeoutStart = timeout.bridge.start(false, vi.fn(async () => {}));
  const timeoutResult = expect(timeoutStart).rejects.toThrow('could not read your location');
  await vi.advanceTimersByTimeAsync(10_000);
  await timeoutResult;
  await timeout.bridge.stop();
});

it('does not emit a fix queued just before stop', async () => {
  const test = setup();
  const onPoint = vi.fn(async () => {});
  const start = test.bridge.start(false, onPoint);
  await vi.waitFor(() => expect(test.callbacks).toHaveLength(1));
  test.callbacks[0].success({ coords: { latitude: 3, longitude: 4 } } as GeolocationPosition);
  const startResult = expect(start).rejects.toThrow('stopped');
  await test.bridge.stop();
  await startResult;
  await Promise.resolve();
  expect(onPoint).not.toHaveBeenCalled();
});

it('stops an admitted share when permission is withdrawn after its first fix', async () => {
  const group = '00000000-0000-4000-8000-000000000003';
  const share = '00000000-0000-4000-8000-000000000004';
  const failure = vi.fn(() => { void controller.stop(); });
  const test = setup('granted', failure);
  const api: ShareApi = {
    start: vi.fn(async () => ({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() })),
    point: vi.fn(async () => {}), stop: vi.fn(async () => {}),
  };
  const controller = new SharingController(test.bridge, api, true);
  const start = controller.start(group, 60, false, true);
  await vi.waitFor(() => expect(test.callbacks).toHaveLength(1));
  test.callbacks[0].success({ coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() } as GeolocationPosition);
  await start;
  // A weak signal or a slow fix must not end the share.
  test.callbacks[0].failure({ code: 2, message: 'weak' } as GeolocationPositionError);
  test.callbacks[0].failure({ code: 3, message: 'slow' } as GeolocationPositionError);
  expect(controller.state).toBe('sharing');
  expect(failure).not.toHaveBeenCalled();
  test.callbacks[0].failure({ code: 1, message: 'provider diagnostic must stay private' } as GeolocationPositionError);
  await vi.waitFor(() => expect(controller.state).toBe('stopped'));
  expect(failure).toHaveBeenCalledWith('Browser could not read your location.');
  expect(test.geolocation.clearWatch).toHaveBeenCalledWith(1);
  expect(api.stop).toHaveBeenCalledWith(group, share);
  const sent = vi.mocked(api.point).mock.calls.length;
  test.callbacks[0].success({ coords: { latitude: 3, longitude: 4 }, timestamp: Date.now() } as GeolocationPosition);
  await Promise.resolve();
  expect(api.point).toHaveBeenCalledTimes(sent);
});
