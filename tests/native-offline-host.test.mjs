import React, { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [], network: undefined, app: undefined, reads: [] }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => state.slots[state.cursor++] ??= { value: initial };
  const mock = { ...actual,
    useState: initial => {
      const held = slot(initial);
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot({ current: initial }).value,
    useEffect: (effect, deps) => {
      const held = slot({});
      if (!held.deps?.every((value, index) => Object.is(value, deps[index]))) {
        held.deps = deps;
        state.cleanups.push(effect());
      }
    },
  };
  return { ...mock, default: mock };
});
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  AppState: { addEventListener: (_name, callback) => {
    state.app = callback;
    return { remove: () => { state.app = undefined; } };
  } },
  Pressable: 'Pressable', SafeAreaView: 'SafeAreaView', Text: 'Text', View: 'View',
  StyleSheet: { create: styles => styles },
}));
vi.mock('../apps/mobile/node_modules/expo-network', () => ({
  NetworkStateType: { NONE: 'NONE', UNKNOWN: 'UNKNOWN' },
  addNetworkStateListener: callback => {
    state.network = callback;
    return { remove: () => { state.network = undefined; } };
  },
  getNetworkStateAsync: () => new Promise((resolve, reject) => state.reads.push({ resolve, reject })),
}));
vi.mock('../apps/mobile/features/shell/phoneUi', () => ({ colours: { navy: '', muted: '', link: '' } }));
import { OfflineHost, connectionStatus } from '../apps/mobile/features/shell/OfflineHost';

const content = React.createElement('Screen', { draft: 'Unsent message' });
function draw() {
  state.cursor = 0;
  return OfflineHost({ children: content });
}
function find(node, type) {
  if (!isValidElement(node)) return undefined;
  if (node.type === type) return node;
  for (const child of [node.props.children].flat(Infinity)) {
    const match = find(child, type);
    if (match) return match;
  }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const offline = { type: 'NONE', isConnected: false };
const online = { type: 'WIFI', isConnected: true, isInternetReachable: true };

afterEach(() => {
  state.cleanups.forEach(cleanup => cleanup?.());
  state.slots = []; state.cleanups = []; state.reads = [];
});

it('shows the notice on disconnect and preserves the mounted screen through reconnect', async () => {
  draw();
  state.reads[0].resolve(online);
  await flush();
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
  state.network(offline);
  let tree = draw();
  expect(find(tree, 'SafeAreaView')).toBeDefined();
  expect(find(tree, 'Screen').props.draft).toBe('Unsent message');
  find(tree, 'Pressable').props.onPress();
  expect(state.reads).toHaveLength(2);
  state.network(online);
  tree = draw();
  expect(find(tree, 'SafeAreaView')).toBeUndefined();
  expect(find(tree, 'Screen')).toBe(content);
});

it('ignores stale reads after events or resume and removes subscriptions on unmount', async () => {
  draw();
  state.network(online);
  state.reads[0].resolve(offline);
  await flush();
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
  state.app('background');
  expect(state.reads).toHaveLength(1);
  state.app('active');
  state.app('active');
  state.reads[2].resolve(online);
  state.reads[1].resolve(offline);
  await flush();
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
  state.app('active');
  const queuedResume = state.app;
  state.cleanups.forEach(cleanup => cleanup?.());
  expect(state.network).toBeUndefined();
  expect(state.app).toBeUndefined();
  queuedResume('active');
  expect(state.reads).toHaveLength(4);
  state.reads[3].resolve(offline);
  await flush();
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
});

it('does not claim offline for unknown state or a failed read', async () => {
  expect(connectionStatus({ type: 'UNKNOWN', isConnected: false })).toBe('unknown');
  expect(connectionStatus({})).toBe('unknown');
  draw();
  state.reads[0].reject(new Error('unavailable'));
  await flush();
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
  state.network(offline);
  expect(find(draw(), 'SafeAreaView')).toBeDefined();
  state.network({ type: 'UNKNOWN' });
  expect(find(draw(), 'SafeAreaView')).toBeUndefined();
});
