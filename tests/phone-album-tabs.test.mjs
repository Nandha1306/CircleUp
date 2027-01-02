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

import { PhoneCircle, PhoneCircleLayout } from '../apps/mobile/features/shell/PhoneCircleLayout';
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

describe('the album on the phone', () => {
  it('loads on the first visit, survives a change of tab and resets for another circle', () => {
    let bar;
    const circle = id => ({ id, name: id, status: 'active', memberCount: 3 });
    const parts = { groups: [], active: circle('hikers'), people: [], busy: false, open() {} };
    hooks.provided.set(PhoneCircle, { photos: group => createElement('Album', { group: group.id }) });
    hooks.provided.set(PhoneShell, { setBar: next => (bar = next), creating: false });

    /** Draw until the effects have settled, then return the albums on screen. */
    function albums() {
      let tree;
      for (let pass = 0; pass < 3; pass++) {
        hooks.cursor = 0;
        tree = PhoneCircleLayout(parts);
      }

      return elements(tree).filter(item => item.type === 'Album').map(item => item.props.group);
    }
    const openTab = name => elements(bar)
      .find(item => item.type === 'Pressable' && elements(item).some(child => child.props.children === name))
      .props.onPress();

    expect(albums()).toEqual([]);

    openTab('Photos');
    expect(albums()).toEqual(['hikers']);

    openTab('Chat');
    expect(albums()).toEqual(['hikers']);

    parts.active = circle('readers');
    expect(albums()).toEqual([]);
  });
});
