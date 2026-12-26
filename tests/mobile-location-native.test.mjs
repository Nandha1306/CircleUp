import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
  const vault = new Map();
  return {
    vault,
    task: undefined,
    watch: undefined,
    running: false,
    remove: vi.fn(),
    notification: vi.fn(async () => true),
    platform: { OS: 'android', Version: 36 },
    foreground: vi.fn(async () => ({ granted: true })),
    background: vi.fn(async () => ({ granted: true })),
    set: vi.fn(async (key, value) => {
      vault.set(key, value);
    }),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    fetcher: vi.fn(),
  };
});

vi.mock('../apps/mobile/node_modules/expo-location', () => ({
  Accuracy: { Balanced: 3 },
  hasServicesEnabledAsync: async () => true,
  getForegroundPermissionsAsync: m.foreground,
  requestForegroundPermissionsAsync: m.foreground,
  getBackgroundPermissionsAsync: m.background,
  requestBackgroundPermissionsAsync: m.background,
  hasStartedLocationUpdatesAsync: async () => m.running,
  stopLocationUpdatesAsync: async () => {
    m.running = false;
    await m.stop();
  },
  startLocationUpdatesAsync: async (...args) => {
    m.running = true;
    await m.start(...args);
  },
  watchPositionAsync: async (_options, callback) => {
    m.watch = callback;
    m.start();
    return { remove: m.remove };
  },
}));

vi.mock('../apps/mobile/node_modules/expo-task-manager', () => ({
  isTaskDefined: () => false,
  isAvailableAsync: async () => true,
  defineTask: (_name, handler) => {
    m.task = handler;
  },
}));

vi.mock('../apps/mobile/node_modules/expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 2,
  getItemAsync: async key => m.vault.get(key) ?? null,
  setItemAsync: m.set,
  deleteItemAsync: async key => {
    m.vault.delete(key);
  },
}));

vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Platform: m.platform,
  PermissionsAndroid: {
    PERMISSIONS: { POST_NOTIFICATIONS: 'notification' },
    RESULTS: { GRANTED: 'granted' },
    check: m.notification,
  },
}));

const group = '00000000-0000-4000-8000-000000000003';
const id = '00000000-0000-4000-8000-000000000004';

function response() {
  return new Response(JSON.stringify({ id, endsAt: new Date(Date.now() + 60_000).toISOString() }), {
    status: 201,
  });
}

function source() {
  const listeners = new Set();
  return {
    locationCredential: async () => ({
      token: 'synthetic-access-token-not-real',
      expiresAt: Date.now() + 900_000,
    }),
    onSessionCleared: listener => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    clear: () => {
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  m.vault.clear();
  m.running = false;
  m.notification.mockResolvedValue(true);
  m.platform.Version = 36;
  m.watch = undefined;
  m.foreground.mockResolvedValue({ granted: true });
  m.background.mockResolvedValue({ granted: true });
  m.fetcher.mockReset();
  m.fetcher.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', m.fetcher);
  vi.stubEnv('EXPO_PUBLIC_API_MODE', 'gateway');
  vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', 'https://gateway.example.org/v1');
  vi.stubEnv('EXPO_PUBLIC_LOCATION_INTEGRATION_READY', '1');
});

describe('A06 Expo native wiring with synthetic SDK adapters', () => {
  it('default-off gateway never asks for permissions or starts collection', async () => {
    vi.stubEnv('EXPO_PUBLIC_LOCATION_INTEGRATION_READY', '0');
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    expect(runtime.enabled).toBe(false);
    await expect(runtime.start(group, 60, true)).rejects.toThrow('Verified');
    expect(m.foreground).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
    await runtime.dispose();
  });

  it('foreground collection starts after admission and stops on logout', async () => {
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');

    const session = source(),
      runtime = createNativeSharing(session);

    await runtime.start(group, 60, false);
    expect(m.start).toHaveBeenCalled();
    expect(m.set).not.toHaveBeenCalled();
    m.watch({ coords: { latitude: 10, longitude: 20 }, timestamp: Date.now() });

    await vi.waitFor(() =>
      expect(m.fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(true),
    );

    session.clear();
    await runtime.stop();
    expect(m.remove).toHaveBeenCalled();
    expect(m.vault.size).toBe(0);
    expect(runtime.state()).toBe('stopped');
    await runtime.dispose();
  });

  it('loads safe pin choices, sends measured accuracy, and revokes only alert consent', async () => {
    const pin = '00000000-0000-4000-8000-000000000005';
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    m.fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          pins: [
            {
              id: pin,
              userId: '00000000-0000-4000-8000-000000000006',
              position: { latitude: 10, longitude: 20, label: 'Library gate' },
              expiresAt,
            },
            {
              id: '00000000-0000-4000-8000-000000000007',
              position: { latitude: 10, longitude: 20, label: 'Expired pin' },
              expiresAt: new Date(Date.now() - 1000).toISOString(),
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    const pins = await runtime.savedPins(group);

    expect(pins).toEqual({ school: false, pins: [{ id: pin, label: 'Library gate', expiresAt }] });
    expect(JSON.stringify(pins)).not.toMatch(/latitude|longitude|userId/);
    expect(m.fetcher.mock.calls[0][0]).toBe(
      `https://gateway.example.org/v1/groups/${group}/location`,
    );
    expect(m.fetcher.mock.calls[0][1]?.method).toBe('GET');
    expect(m.fetcher.mock.calls[0][1]?.headers.Authorization).toBe(
      'Bearer synthetic-access-token-not-real',
    );
    expect(m.fetcher.mock.calls[0][1]?.cache).toBe('no-store');

    m.fetcher.mockResolvedValueOnce(response());
    const consent = { pinId: pin, consent: true };
    await runtime.start(group, 60, false, consent);

    const create = m.fetcher.mock.calls.find(([, options]) => options?.method === 'POST');
    expect(JSON.parse(String(create?.[1]?.body))).toEqual({
      durationSeconds: 60,
      arrivalAlert: consent,
    });
    expect(runtime.arrivalAlertActive()).toBe(true);

    m.watch({
      coords: { latitude: 10, longitude: 20, accuracy: 18 },
      timestamp: Date.now(),
    });
    await vi.waitFor(() =>
      expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1),
    );
    const firstPoint = m.fetcher.mock.calls.find(([, options]) => options?.method === 'PUT');
    expect(JSON.parse(String(firstPoint?.[1]?.body)).accuracyMeters).toBe(18);

    await runtime.revokeArrivalAlert();

    expect(runtime.state()).toBe('sharing');
    expect(runtime.arrivalAlertActive()).toBe(false);
    expect(m.fetcher.mock.calls.some(([url, options]) =>
      String(url).endsWith('/arrival-alert') && options?.method === 'DELETE',
    )).toBe(true);

    m.watch({
      coords: { latitude: 10, longitude: 20, accuracy: 12 },
      timestamp: Date.now(),
    });
    await vi.waitFor(() =>
      expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(2),
    );
    const points = m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT');
    expect(JSON.parse(String(points[1][1]?.body))).not.toHaveProperty('accuracyMeters');

    await runtime.dispose();
  });

  it('keeps only the alert flag for opted-in background shares and clears it on revocation', async () => {
    const pin = '00000000-0000-4000-8000-000000000005';
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());

    await runtime.start(group, 60, true, { pinId: pin, consent: true });

    const stored = JSON.parse([...m.vault.values()][0]);
    expect(stored.arrivalAlertEnabled).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/pinId|latitude|longitude/);

    const event = {
      data: {
        locations: [
          { coords: { latitude: 10, longitude: 20, accuracy: 18 }, timestamp: Date.now() },
        ],
      },
    };
    await m.task(event);
    const firstPoint = m.fetcher.mock.calls.find(([, options]) => options?.method === 'PUT');
    expect(JSON.parse(String(firstPoint?.[1]?.body)).accuracyMeters).toBe(18);

    await runtime.revokeArrivalAlert();

    const afterRevocation = JSON.parse([...m.vault.values()][0]);
    expect(afterRevocation.arrivalAlertEnabled).toBe(false);
    await m.task(event);
    await vi.waitFor(() =>
      expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(2),
    );
    const points = m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT');
    expect(JSON.parse(String(points[1][1]?.body))).not.toHaveProperty('accuracyMeters');
    await runtime.dispose();
  });

  it('keeps alert consent active when server revocation fails, then allows a retry', async () => {
    const pin = '00000000-0000-4000-8000-000000000005';
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());

    await runtime.start(group, 60, false, { pinId: pin, consent: true });
    m.fetcher.mockRejectedValueOnce(new Error('Network unavailable'));

    await expect(runtime.revokeArrivalAlert()).rejects.toThrow('Network unavailable');
    expect(runtime.arrivalAlertActive()).toBe(true);

    await runtime.revokeArrivalAlert();
    expect(runtime.arrivalAlertActive()).toBe(false);

    await runtime.dispose();
  });

  it('background service has a visible notification and withdrawal prevents later emissions', async () => {
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await runtime.start(group, 60, true);

    expect(m.start).toHaveBeenCalledWith(
      'circleup-location-share-v1',
      expect.objectContaining({
        foregroundService: expect.objectContaining({
          killServiceOnDestroy: true,
          notificationTitle: 'CircleUp location sharing',
        }),
      }),
    );

    expect(m.vault.size).toBe(1);
    expect([...m.vault.values()][0]).not.toMatch(/latitude|longitude|refreshToken/);

    const event = {
      data: { locations: [{ coords: { latitude: 10, longitude: 20 }, timestamp: Date.now() }] },
    };

    await m.task(event);
    const before = m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT').length;
    expect(before).toBe(1);
    m.foreground.mockResolvedValue({ granted: false });
    await m.task(event);
    await m.task(event);

    expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(
      before,
    );

    expect(m.running).toBe(false);
    expect(m.vault.size).toBe(0);
    await runtime.dispose();
  });

  it('foreground sharing does not require notification permission', async () => {
    m.notification.mockResolvedValue(false);
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await runtime.start(group, 60, false);
    await runtime.check();
    expect(runtime.state()).toBe('sharing');
    expect(m.notification).not.toHaveBeenCalled();
    await runtime.dispose();
  });

  it('Android before 13 does not check the runtime notification permission', async () => {
    m.platform.Version = 32;
    m.notification.mockResolvedValue(false);
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await runtime.start(group, 60, true);
    await runtime.check();
    expect(runtime.state()).toBe('sharing');
    expect(m.notification).not.toHaveBeenCalled();
    await runtime.dispose();
  });

  it('notification withdrawal stops background collection before another point', async () => {
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await runtime.start(group, 60, true);

    const event = {
      data: { locations: [{ coords: { latitude: 10, longitude: 20 }, timestamp: Date.now() }] },
    };

    await m.task(event);
    expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
    m.notification.mockResolvedValue(false);
    await m.task(event);
    expect(m.fetcher.mock.calls.filter(([, options]) => options?.method === 'PUT')).toHaveLength(1);
    expect(m.running).toBe(false);
    expect(m.vault.size).toBe(0);
    await runtime.dispose();
  });

  it('notification withdrawal is also checked by the interactive runtime', async () => {
    m.fetcher.mockResolvedValueOnce(response());
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await runtime.start(group, 60, true);
    m.notification.mockResolvedValue(false);
    await runtime.check();
    expect(runtime.state()).toBe('stopped');
    expect(m.running).toBe(false);
    expect(m.vault.size).toBe(0);
    await runtime.dispose();
  });

  it('backgrounding while foreground start prepares cancels before permission or admission', async () => {
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    const starting = runtime.start(group, 60, false);
    await runtime.backgrounded();
    await starting;
    expect(m.foreground).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
    expect(m.fetcher).not.toHaveBeenCalled();
    await runtime.dispose();
  });

  it('SecureStore failure cancels the admitted share without starting native collection', async () => {
    m.fetcher.mockResolvedValueOnce(response());
    m.set.mockRejectedValueOnce(new Error('Native vault failure'));
    const { createNativeSharing } = await import('../apps/mobile/features/location/native');
    const runtime = createNativeSharing(source());
    await expect(runtime.start(group, 60, true)).rejects.toThrow();
    expect(m.start).not.toHaveBeenCalled();
    expect(m.vault.size).toBe(0);
    expect(m.fetcher.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(true);
    await runtime.dispose();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
