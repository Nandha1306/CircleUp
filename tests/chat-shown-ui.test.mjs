import { afterEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, contexts: new Map() }));
const phone = vi.hoisted(() => ({ currentState: 'active', listener: undefined, remove: vi.fn() }));
const reactMock = vi.hoisted(() => async importOriginal => {
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const mocked = {
    ...(await importOriginal()),
    useContext: context => hooks.contexts.get(context) ?? context._currentValue,
    useState: initial => {
      const held = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [held.value, next => { held.value = next; }];
    },
    useEffect: effect => {
      const held = slot(() => ({}));
      if (!held.ran) Object.assign(held, { ran: true, cleanup: effect() });
    },
  };
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: (_name, listener) => {
      phone.listener = listener;
      return { remove: phone.remove };
    },
  },
}));

import { WorkspacePageVisible } from '../packages/browser/Workspace';
import { ChatOnScreen } from '../packages/chat-ui/visibility';
import { useChatShown as webShown } from '../apps/web/features/useChatShown';
import { useChatShown as phoneShown } from '../apps/mobile/features/useChatShown';

/** Run one of the two hooks as a screen would. */
function draw(hook) {
  hooks.cursor = 0;
  return hook();
}

afterEach(() => {
  hooks.slots.forEach(slot => slot.cleanup?.());
  Object.assign(hooks, { slots: [], cursor: 0 });
  hooks.contexts.clear();
  vi.unstubAllGlobals();
});

it('counts the web chat as shown only with its tab, its page and the browser tab in view', () => {
  const listeners = {};
  const page = {
    visibilityState: 'visible',
    addEventListener: (name, listener) => { listeners[name] = listener; },
    removeEventListener: name => { delete listeners[name]; },
  };
  vi.stubGlobal('document', page);
  expect(draw(webShown)).toBe(true);

  for (const context of [ChatOnScreen, WorkspacePageVisible]) {
    hooks.contexts.set(context, false);
    expect(draw(webShown)).toBe(false);
    hooks.contexts.delete(context);
  }

  page.visibilityState = 'hidden';
  listeners.visibilitychange();
  expect(draw(webShown)).toBe(false);
  page.visibilityState = 'visible';
  listeners.visibilitychange();
  expect(draw(webShown)).toBe(true);
});

it('counts the phone chat as shown only with its tab chosen and the app in front', () => {
  expect(draw(phoneShown)).toBe(true);

  phone.listener('background');
  expect(draw(phoneShown)).toBe(false);
  phone.listener('active');
  expect(draw(phoneShown)).toBe(true);

  hooks.contexts.set(ChatOnScreen, false);
  expect(draw(phoneShown)).toBe(false);
});
