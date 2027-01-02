import { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ slots: [], index: 0, effects: [], shown: true, change: undefined }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => state.slots[state.index++] ??= { value: initial };
  return { ...actual,
    useContext: () => state.shown,
    useMemo: work => work(),
    useState: initial => {
      const held = slot(initial);
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot({ current: initial }).value,
    useEffect: (work, deps) => {
      const held = slot({});
      if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
      state.effects.push(() => { held.cleanup?.(); held.deps = deps; held.cleanup = work(); });
      // Keep the effect record beside its hook slot.
      Object.assign(held, { deps });
    },
  };
});
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  AppState: { currentState: 'active', addEventListener: (_event, fn) => {
    state.change = fn;
    return { remove() {} };
  } },
  Linking: { openURL: vi.fn(() => Promise.reject(new Error('unavailable'))) },
  Pressable: 'Pressable', Text: 'Text', View: 'View',
}));
vi.mock('../apps/mobile/node_modules/@maplibre/maplibre-react-native', () => ({
  Camera: 'Camera', GeoJSONSource: 'Source', Layer: 'Layer', Map: 'Map', ViewAnnotation: 'Annotation',
}));
import { GeographicMap } from '../apps/mobile/GeographicMap';

const markers = [{ key: 'a', label: 'Member', pin: false, x: 0, y: 0, latitude: 30, longitude: 12 }];
const camera = { jumpTo: vi.fn(), fitBounds: vi.fn() };
const foreground = vi.fn();

/** Find the mocked native element in the returned React tree. */
function find(node, type, predicate = () => true) {
  if (!isValidElement(node)) return undefined;
  if (node.type === type && predicate(node.props)) return node;
  for (const child of [node.props.children].flat(Infinity)) {
    const match = find(child, type, predicate);
    if (match) return match;
  }
}

function render() {
  state.index = 0;
  state.effects = [];
  const tree = GeographicMap({ foreground, markers });
  const ref = find(tree, 'Camera')?.props.ref;
  if (ref) ref.current = camera;
  state.effects.forEach(effect => effect());
  return tree;
}

afterEach(() => {
  state.slots.forEach(slot => slot.cleanup?.());
  state.slots = [];
  state.shown = true;
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('removes the native map and reports hidden state when the tab or app is hidden', () => {
  vi.useFakeTimers();
  expect(find(render(), 'Source').props.data.features).toHaveLength(1);
  state.shown = false;
  expect(render()).toBeNull();
  expect(foreground).toHaveBeenLastCalledWith(false);
  state.shown = true;
  render();
  state.change('background');
  expect(render()).toBeNull();
  expect(foreground).toHaveBeenLastCalledWith(false);
});

it('refits the current points after retry and handles attribution failures separately', async () => {
  vi.useFakeTimers();
  find(render(), 'Map').props.onDidFinishLoadingMap();
  render();
  expect(camera.jumpTo).toHaveBeenCalledWith({ center: [12, 30], zoom: 15 });
  find(render(), 'Map').props.onDidFailLoadingMap();
  const retry = find(render(), 'Pressable', props => props.children?.props?.children === 'Retry map');
  retry.props.onPress();
  camera.jumpTo.mockClear();
  find(render(), 'Map').props.onDidFinishLoadingMap();
  render();
  expect(camera.jumpTo).toHaveBeenCalledWith({ center: [12, 30], zoom: 15 });
  const link = find(render(), 'Text', props => props.children === 'OpenFreeMap');
  link.props.onPress();
  await Promise.resolve();
  expect(find(render(), 'Map')).toBeDefined();
  expect(find(render(), 'Text', props => props.children === 'Could not open the attribution link.')).toBeDefined();
});
