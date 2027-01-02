import { afterEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  channel: vi.fn().mockResolvedValue(undefined), permission: vi.fn(),
  removeChannel: vi.fn().mockResolvedValue(undefined),
  last: vi.fn().mockResolvedValue(null), clear: vi.fn(), remove: vi.fn(),
  refresh: vi.fn(), effects: [], listener: undefined,
}));
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const mocked = { ...actual,
    useState: value => [value, vi.fn()], useRef: value => ({ current: value }),
    useEffect: work => native.effects.push(work()),
  };
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Platform: { OS: 'android' }, StyleSheet: { create: value => value }, Text: 'Text', View: 'View',
}));
vi.mock('../apps/mobile/node_modules/expo-secure-store', () => ({
  getItemAsync: vi.fn(), setItemAsync: vi.fn(), deleteItemAsync: vi.fn(),
}));
vi.mock('../apps/mobile/node_modules/expo-notifications', () => ({
  setNotificationChannelAsync: native.channel,
  deleteNotificationChannelAsync: native.removeChannel,
  AndroidAudioUsage: { NOTIFICATION_RINGTONE: 6 },
  requestPermissionsAsync: native.permission,
  AndroidImportance: { MAX: 5 }, AndroidNotificationVisibility: { PRIVATE: 0 },
  getLastNotificationResponseAsync: native.last,
  clearLastNotificationResponseAsync: native.clear,
  addNotificationResponseReceivedListener: listener => {
    native.listener = listener;
    return { remove: native.remove };
  },
}));
vi.mock('../apps/mobile/features/calls/incoming-call', () => ({
  callPageCoversApps: () => true, openCallPageSettings: vi.fn(),
}));
vi.mock('../packages/calls-ui/ringer', () => ({ refreshRingingCalls: native.refresh }));

import { PhoneNotifications } from '../apps/mobile/features/notifications/PhoneNotifications';

const response = expiresAt => ({ notification: { request: { content: {
  data: { kind: 'call', expiresAt: String(expiresAt) },
} } } });
const flush = () => new Promise(resolve => setImmediate(resolve));
function mount() {
  const controller = { sessionEpoch: 1, onBeforeLogout: vi.fn(() => vi.fn()) };
  PhoneNotifications({ controller, baseUrl: 'https://synthetic.invalid', openInbox: vi.fn() });
  return controller;
}
afterEach(() => {
  native.effects.splice(0).forEach(cleanup => cleanup?.());
  vi.clearAllMocks();
  native.last.mockResolvedValue(null);
});

it('SDK simulation creates the ringing channel on mount without asking for permission', async () => {
  mount();
  await flush();
  expect(native.channel).toHaveBeenCalledExactlyOnceWith('circleup-ringing', {
    name: 'CircleUp calls', importance: 5, lockscreenVisibility: 0,
    sound: 'call_ring.wav', audioAttributes: { usage: 6 },
    vibrationPattern: Array(60).fill(1000),
  });
  expect(native.removeChannel).toHaveBeenCalledExactlyOnceWith('circleup-calls');
  expect(native.permission).not.toHaveBeenCalled();
});

it('SDK simulation refreshes authenticated ringing for fresh warm/cold taps, never stale or switched sessions', async () => {
  native.last.mockResolvedValue(response(Date.now() + 30_000));
  const controller = mount();
  await flush();
  expect(native.refresh).toHaveBeenCalledTimes(1);
  expect(native.clear).toHaveBeenCalledOnce();
  native.listener(response(Date.now() + 30_000));
  expect(native.refresh).toHaveBeenCalledTimes(2);
  native.listener(response(Date.now() - 1));
  controller.sessionEpoch++;
  native.listener(response(Date.now() + 30_000));
  expect(native.refresh).toHaveBeenCalledTimes(2);
});

it('SDK simulation ignores delayed cold responses after unmount and removes the listener', async () => {
  let resolve;
  native.last.mockReturnValue(new Promise(done => { resolve = done; }));
  mount();
  native.effects.splice(0).forEach(cleanup => cleanup?.());
  resolve(response(Date.now() + 30_000));
  await flush();
  expect(native.refresh).not.toHaveBeenCalled();
  expect(native.remove).toHaveBeenCalledOnce();
});
