import { isValidElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Calls } from '../packages/calls-ui/Calls';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, controller: undefined, state: {} }));

vi.mock('react', async importOriginal => {
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());

  return {
    ...await importOriginal(),
    useState: initial => {
      const held = slot(() => ({ value: initial }));
      return [held.value, next => { held.value = next; }];
    },
    useRef: initial => slot(() => ({ current: initial })),
    useId: () => 'test-id',
    useSyncExternalStore: () => hooks.state,
    useEffect: (effect, deps) => {
      const held = slot(() => ({}));
      if (deps && held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
      held.deps = deps;
      effect();
    },
  };
});
vi.mock('../packages/calls-ui/useRinging', () => ({ useRinging: () => false }));
vi.mock('../packages/member-ui/hold', () => ({ useWorkspaceHold: () => {} }));
vi.mock('../packages/calls-ui/controller', () => ({
  CallController: class {
    constructor() { return hooks.controller; }
  },
}));

const inCall = id => ({ phase: 'in-call', call: { id, mode: 'audio' }, participants: [], notice: '', busy: false });

/** Every button in the returned elements, by its text. */
function buttons(node, found = {}) {
  if (Array.isArray(node)) node.forEach(child => buttons(child, found));
  else if (isValidElement(node)) {
    if (node.type === 'button') found[node.props.children] = node.props;
    buttons(node.props.children, found);
  }
  return found;
}

let panel;

beforeEach(() => {
  Object.assign(hooks, { slots: [], cursor: 0, state: inCall('c1') });
  hooks.controller = { end: vi.fn(), refresh: vi.fn(), dispose: vi.fn() };
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });

  // Calls creates the controller in an effect; the next render returns its panel.
  const props = { api: {}, createRoom() {}, members: [], selfId: 'me', version: 1 };
  Calls(props);
  hooks.cursor = 0;
  panel = Calls(props);
  hooks.slots = [];
});

/** Draw the panel twice, so that what its effects changed is on screen. */
function show() {
  hooks.cursor = 0;
  panel.type(panel.props);
  hooks.cursor = 0;
  return buttons(panel.type(panel.props));
}

it('asks before ending, and Keep talking does not end the call', () => {
  show()['End for everyone'].onClick();
  expect(hooks.controller.end).not.toHaveBeenCalled();

  show()['Keep talking'].onClick();

  expect(show()['End for everyone']).toBeDefined();
  expect(show()['Keep talking']).toBeUndefined();
  expect(hooks.controller.end).not.toHaveBeenCalled();
});

it('ends only on End call', () => {
  show()['End for everyone'].onClick();
  show()['End call'].onClick();

  expect(hooks.controller.end).toHaveBeenCalledOnce();
});

it('closes the question when the call ends or another call starts', () => {
  show()['End for everyone'].onClick();
  hooks.state = inCall('c2');
  expect(show()['Keep talking']).toBeUndefined();

  show()['End for everyone'].onClick();
  hooks.state = { ...inCall('c2'), phase: 'idle' };
  show();
  hooks.state = inCall('c2');
  expect(show()['Keep talking']).toBeUndefined();
});
