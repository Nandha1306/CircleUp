import { createElement, isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
// Native map behavior has its own renderer tests; these tests exercise navigation.
vi.mock('../apps/mobile/GeographicMap', () => ({ GeographicMap: () => null }));

// No React Native renderer exists here, so hooks run in a tiny runtime and the tree is read directly.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, provided: new Map() }));

const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { value: initial };

    return hooks.slots[index];
  };
  const mocked = {
    ...actual,
    useContext: context => hooks.provided.get(context) ?? context._currentValue,
    useState: initial => {
      const held = slot(initial);

      return [held.value, next => (held.value = next)];
    },
    useEffect: (effect, deps) => {
      const held = slot({}).value;
      if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;

      held.cleanup?.();
      held.deps = deps;
      held.cleanup = effect() ?? undefined;
    },
  };

  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  StyleSheet: { create: styles => styles },
  ActivityIndicator: 'ActivityIndicator',
  Modal: 'Modal',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  BackHandler: { addEventListener: () => ({ remove() {} }) },
}));

import { PhoneCircleLayout } from '../apps/mobile/features/shell/PhoneCircleLayout';
import { PhoneShell } from '../apps/mobile/features/shell/phoneUi';

/** List every element, however deep. */
function elements(tree) {
  const found = [];
  const visit = node => {
    for (const item of [node].flat(4)) {
      if (!isValidElement(item)) continue;
      found.push(item);
      visit(item.props.children);
    }
  };
  visit(tree);

  return found;
}

describe('the invite link field on the phone', () => {
  const join = createElement('Join');
  const parts = { groups: [], people: [], busy: false, open() {}, join };
  hooks.provided.set(PhoneShell, { setBar() {}, creating: false });

  /** Draw with the current hook state. */
  function draw() {
    hooks.cursor = 0;

    return elements(PhoneCircleLayout(parts));
  }
  const fields = () => draw().filter(item => item.type === 'Join').length;
  const headings = () => draw().filter(item => item.props.children === 'Join with a link').length;

  it('shows it once on the circles home and once on the New group form', () => {
    expect([headings(), fields()]).toEqual([1, 1]);

    draw().find(item => item.props.label === 'New circle').props.press();
    expect([headings(), fields()]).toEqual([1, 1]);
  });

  it('shows no empty heading when the app was opened from a link', () => {
    parts.join = null;
    expect(headings()).toBe(0);

    draw().find(item => item.props.label === 'Cancel').props.press();
    expect(headings()).toBe(0);
  });
});
