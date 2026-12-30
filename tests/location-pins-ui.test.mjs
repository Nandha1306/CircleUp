import { isValidElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// No React Native renderer exists here, so hooks run in a tiny runtime and the tree is read directly.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
const phone = vi.hoisted(() => ({ currentState: 'active' }));

const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.every((value, index) => Object.is(value, after[index]));
  const mocked = {
    ...actual,
    useState: initial => {
      const held = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot(() => ({ current: initial })),
    useCallback: (callback, deps) => {
      const held = slot(() => ({}));
      if (!same(held.deps, deps)) Object.assign(held, { deps, callback });
      return held.callback;
    },
    useEffect: (effect, deps) => {
      const held = slot(() => ({ index: hooks.cursor }));
      if (same(held.deps, deps)) return;
      hooks.cleanups[held.index]?.();
      held.deps = deps;
      hooks.cleanups[held.index] = effect();
    },
  };

  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  StyleSheet: { create: styles => styles },
  // The member agrees to every question.
  Alert: { alert: (_title, _text, buttons) => buttons.at(-1).onPress() },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Switch: 'Switch',
  Text: 'Text',
  View: 'View',
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: () => ({ remove: () => {} }),
  },
}));

import { LocationScreen } from '../apps/mobile/features/location/LocationScreen';

const hint = 'Save a pin in this circle before enabling an arrival alert.';
let sharing;

beforeEach(() => {
  vi.useFakeTimers();
  phone.currentState = 'active';
  sharing = {
    enabled: true,
    state: () => 'stopped',
    check: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    arrivalAlertActive: () => false,
    sendSpot: vi.fn(async () => {}),
    savedPins: vi.fn(async () => ({ school: false, pins: [] })),
  };
});

afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup?.());
  Object.assign(hooks, { slots: [], cursor: 0, cleanups: [] });
  vi.useRealTimers();
});

/** Draw the screen again with the current state and return every element in it. */
function draw() {
  hooks.cursor = 0;
  const found = [];
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement(node)) return;
    found.push(node);
    walk(node.props.children);
  };
  walk(LocationScreen({ sharing, group: 'circle-1', name: 'Hikers' }));
  return found;
}

const texts = () => draw().filter(node => node.type === 'Text').map(node => [node.props.children].flat().join(''));

it('notices a pin somebody else saved, without showing a loading text', async () => {
  draw();
  await vi.advanceTimersByTimeAsync(0);
  expect(texts()).toContain(hint);

  sharing.savedPins.mockResolvedValue({ school: false, pins: [{ id: 'p1', label: 'Home' }] });
  await vi.advanceTimersByTimeAsync(9_000);
  expect(texts()).toContain(hint);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(texts()).not.toContain(hint);
  expect(texts().join()).not.toContain('Loading active saved pins');
});

it('keeps the pins when a quiet read fails, and does not read in the background', async () => {
  sharing.savedPins.mockResolvedValue({ school: false, pins: [{ id: 'p1', label: 'Home' }] });
  draw();
  await vi.advanceTimersByTimeAsync(0);

  sharing.savedPins.mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sharing.savedPins).toHaveBeenCalledTimes(2);
  expect(texts()).not.toContain(hint);
  expect(texts().join()).not.toContain('could not be loaded');

  phone.currentState = 'background';
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sharing.savedPins).toHaveBeenCalledTimes(2);
});

it('lets a slow read finish instead of starting another one', async () => {
  let answer;
  sharing.savedPins.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  draw();
  await vi.advanceTimersByTimeAsync(25_000);
  expect(sharing.savedPins).toHaveBeenCalledTimes(1);

  answer({ school: false, pins: [{ id: 'p1', label: 'Home' }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(texts()).not.toContain(hint);
  expect(texts().join()).not.toContain('Loading active saved pins');
});

it('reads the pins again after sending my own spot', async () => {
  draw();
  await vi.advanceTimersByTimeAsync(0);
  sharing.savedPins.mockResolvedValue({ school: false, pins: [{ id: 'p1', label: 'My spot' }] });

  const send = draw().filter(node => node.type === 'Pressable')
    .find(node => JSON.stringify(node.props.children).match(/spot/i));
  send.props.onPress();
  await vi.advanceTimersByTimeAsync(0);
  expect(sharing.sendSpot).toHaveBeenCalledWith('circle-1');
  expect(texts()).not.toContain(hint);
});
