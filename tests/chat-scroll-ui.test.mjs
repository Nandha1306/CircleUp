import { isValidElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { GroupChat } from '../apps/web/features/GroupChat';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, pending: [], chat: {} }));

vi.mock('react', async importOriginal => ({
  ...await importOriginal(),
  useState: initial => {
    const held = (hooks.slots[hooks.cursor++] ??= { value: initial });
    return [held.value, value => { held.value = value; }];
  },
  useRef: initial => (hooks.slots[hooks.cursor++] ??= { current: initial }),
  useEffect: (effect, deps) => {
    const held = (hooks.slots[hooks.cursor++] ??= {});
    if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
    held.deps = deps;
    hooks.pending.push(() => { held.cleanup?.(); held.cleanup = effect(); });
  },
  useLayoutEffect: (effect, deps) => {
    const held = (hooks.slots[hooks.cursor++] ??= {});
    if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
    held.deps = deps;
    hooks.pending.push(() => {
      held.cleanup?.();
      held.cleanup = effect();
    });
  },
}));
vi.mock('../packages/chat-ui/useChat', () => ({ maxMessageLength: 2000, useChat: () => hooks.chat }));
vi.mock('../packages/chat-ui/useMessageReport', () => ({ useMessageReport: () => ({}) }));

/** A thread element with no layout; the test changes its height by hand. */
const element = () => ({ clientHeight: 0, scrollHeight: 900, scrollTo: vi.fn() });

/** Find the message log in the returned elements. */
function findLog(node) {
  if (Array.isArray(node)) return node.map(findLog).find(Boolean);
  if (!isValidElement(node)) return undefined;
  return node.props.role === 'log' ? node : findLog(node.props.children);
}

let observers;
let threadRef;

beforeEach(() => {
  Object.assign(hooks, { slots: [], cursor: 0, pending: [], chat: { messages: [], draft: '', photo: {} } });
  observers = [];
  threadRef = undefined;
  vi.stubGlobal('ResizeObserver', class {
    constructor(resized) {
      this.resized = resized;
      observers.push(this);
    }
    observe(target) { this.target = target; }
    disconnect() { this.disconnected = true; }
  });
});

/** Render once, attach the thread like React does, then run the effects. */
function render(thread) {
  hooks.cursor = 0;
  const log = findLog(GroupChat({ groupName: 'College Friends' }));
  // React 19 passes ref as a prop, and empties it when the element is removed.
  threadRef = log?.props.ref ?? threadRef;
  if (threadRef) threadRef.current = log ? thread : null;
  hooks.pending.splice(0).forEach(run => run());
}

it('scrolls to the end when the hidden thread appears, and on no other size change', () => {
  const thread = element();
  render(thread);
  thread.scrollTo.mockClear();

  thread.clientHeight = 300;
  observers[0].resized();
  expect(thread.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 900 });

  thread.clientHeight = 200;
  observers[0].resized();
  expect(thread.scrollTo).toHaveBeenCalledTimes(1);

  thread.clientHeight = 0;
  observers[0].resized();
  thread.clientHeight = 300;
  observers[0].resized();
  expect(thread.scrollTo).toHaveBeenCalledTimes(2);
});

it('watches the new thread after chat was turned off and on again', () => {
  render(element());

  hooks.chat = { chatDisabled: true, draft: '', photo: {} };
  render();
  expect(observers[0].disconnected).toBe(true);

  const returned = element();
  hooks.chat = { messages: [], draft: '', photo: {} };
  render(returned);
  expect(observers).toHaveLength(2);
  expect(observers[1].target).toBe(returned);
});
