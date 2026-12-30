import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A small hook runtime, as in the other screen tests: enough to drive useChat without a renderer.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
vi.mock('react', async importOriginal => {
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.length === after.length &&
    before.every((value, index) => Object.is(value, after[index]));
  return {
    ...(await importOriginal()),
    useState: initial => {
      const held = slot(() => ({ value: initial }));
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot(() => ({ current: initial })),
    useMemo: (create, deps) => {
      const held = slot(() => ({}));
      if (!same(held.deps, deps)) Object.assign(held, { deps, value: create() });
      return held.value;
    },
    useEffect: (effect, deps) => {
      const held = slot(() => ({ index: hooks.cursor }));
      if (same(held.deps, deps)) return;
      hooks.cleanups[held.index]?.();
      held.deps = deps;
      hooks.cleanups[held.index] = effect();
    },
  };
});

import { useChat } from '../packages/chat-ui/useChat';
import { typingText } from '../packages/chat-ui/marks';

const message = (n, senderId = 'other') =>
  ({ id: 'm' + n, senderId, body: 'body ' + n, createdAt: '2027-01-15T12:00:00Z' });
const members = ['me', 'pavi', 'niviya']
  .map(userId => ({ userId, role: 'member', displayName: userId[0].toUpperCase() + userId.slice(1) }));
const session = { identity: { userId: 'me' }, access: async () => 'token' };

let server;
let calls;
let shown;
let props;
let chat;

/** Newest first, two pages of two; `server` holds what each answers. */
beforeEach(() => {
  vi.useFakeTimers();
  server = {
    newest: { items: [message(4, 'me'), message(3)], nextCursor: '3' },
    older: { items: [message(2), message(1)] },
    markFails: false,
  };
  calls = [];
  shown = true;
  props = { origin: 'https://api.test', groupId: 'circle', groupName: 'Circle', session, members, version: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url, { method }) => {
    const path = url.split('/messages')[1];
    calls.push(method + ' ' + path);
    if (method !== 'GET') return new Response(null, { status: method === 'PUT' && server.markFails ? 503 : 204 });
    const page = path ? server.older : server.newest;
    return page ? Response.json(page) : new Response('{}', { status: 503 });
  }));
});

afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup?.());
  Object.assign(hooks, { slots: [], cleanups: [], cursor: 0 });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render() {
  hooks.cursor = 0;
  chat = useChat(props, () => 'key', () => shown);
}
/** Draw, let the requests answer, and draw again until nothing new starts. */
async function settle() {
  for (let turn = 0; turn < 4; turn++) {
    render();
    await vi.advanceTimersByTimeAsync(0);
  }
  render();
}
const changed = async () => {
  props = { ...props, version: props.version + 1 };
  await settle();
};
const sent = prefix => calls.filter(call => call.startsWith(prefix));
const bodies = () => chat.messages?.map(item => item.id);

it('words the typing line', () => {
  expect(typingText([])).toBe('');
  expect(typingText(['Pavi'])).toBe('Pavi is typing…');
  expect(typingText(['Pavi', 'Niviya'])).toBe('Pavi and Niviya are typing…');
  expect(typingText(['A', 'B', 'C'])).toBe('Several people are typing…');
});

it('works with an older server that sends neither field', async () => {
  await settle();
  expect(bodies()).toEqual(['m3', 'm4']);
  expect(chat.typingText).toBe('');
  expect(chat.messages.every(item => !item.seenBy)).toBe(true);
});

it('reports typing at most once every 5 seconds, only while there is text, and ignores failure', async () => {
  await settle();
  for (const text of [' ', 'H', 'He', 'Hel']) {
    chat.setDraft(text);
    await settle();
  }
  expect(sent('POST /typing')).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(5000);
  await settle();
  // Time passing alone is not typing.
  expect(sent('POST /typing')).toHaveLength(1);
  fetch.mockRejectedValueOnce(Error('offline'));
  chat.setDraft('Hell');
  await settle();
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/typing'))).toHaveLength(2);
  expect(chat.error).toBe('');
});

it('shows typing names for 8 seconds and counts who has seen my newest message', async () => {
  server.newest = {
    ...server.newest,
    typing: ['pavi', 'niviya'],
    readBy: [{ userId: 'pavi', messageId: 'm4' }, { userId: 'niviya', messageId: 'm3' }],
  };
  await settle();
  expect(chat.typingText).toBe('Pavi and Niviya are typing…');
  expect(chat.messages.map(item => item.seenBy)).toEqual([0, 1]);

  await vi.advanceTimersByTimeAsync(7999);
  render();
  expect(chat.typingText).not.toBe('');
  await vi.advanceTimersByTimeAsync(1);
  render();
  expect(chat.typingText).toBe('');
});

it('marks as read only while shown, once per message, and tries a failed mark again', async () => {
  shown = false;
  await settle();
  expect(sent('PUT')).toHaveLength(0);

  server.markFails = true;
  shown = true;
  render();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent('PUT /read')).toHaveLength(1);

  server.markFails = false;
  await changed();
  await changed();
  expect(sent('PUT /read')).toHaveLength(2);
  expect(JSON.parse(fetch.mock.calls.findLast(([url]) => url.endsWith('/read'))[1].body)).toEqual({ messageId: 'm4' });

  server.newest = { items: [message(5), message(4, 'me')], nextCursor: '4' };
  await changed();
  expect(sent('PUT /read')).toHaveLength(3);
});

it('keeps older pages over a refresh, drops a removed old message, and keeps all on a failed page', async () => {
  await settle();
  chat.older();
  await settle();
  expect(bodies()).toEqual(['m1', 'm2', 'm3', 'm4']);

  server.older = { items: [message(2)] };
  await changed();
  expect(bodies()).toEqual(['m2', 'm3', 'm4']);

  const kept = server.older;
  server.older = undefined;
  server.newest = { items: [message(5), message(4, 'me')], nextCursor: '4' };
  await changed();
  expect(bodies()).toEqual(['m2', 'm3', 'm4']);
  expect(chat.error).not.toBe('');

  server.older = kept;
  await changed();
  expect(bodies()).toEqual(['m2', 'm4', 'm5']);
});

it('keeps a request for older messages made while a refresh is running', async () => {
  await settle();
  const usual = fetch.getMockImplementation();
  let release;
  fetch.mockImplementationOnce((...request) => new Promise(resolve => {
    release = () => resolve(usual(...request));
  }));

  await changed();
  chat.older();
  release();
  await settle();
  expect(bodies()).toEqual(['m1', 'm2', 'm3', 'm4']);
});

it('finishes a long read although changes keep arriving, then reads once more', async () => {
  await settle();
  calls = [];
  const answers = [];
  fetch.mockImplementation((url, { method }) => new Promise(resolve => {
    calls.push(method);
    if (method === 'GET') answers.push(() => resolve(Response.json({ items: [message(9)] })));
    else resolve(new Response(null, { status: 204 }));
  }));

  for (let change = 0; change < 3; change++) await changed();
  expect(sent('GET')).toHaveLength(1);
  answers[0]();
  await settle();
  expect(bodies()).toEqual(['m9']);
  expect(sent('GET')).toHaveLength(2);
});

it('never shows the previous circle, or sends its draft as typing there', async () => {
  server.newest = { ...server.newest, typing: ['pavi'] };
  await settle();
  chat.setDraft('secret');
  await settle();

  props = { ...props, groupId: 'next' };
  calls = [];
  fetch.mockImplementation(() => new Promise(() => {}));
  render();
  render();
  expect(chat.messages).toBeUndefined();
  expect(chat.typingText).toBe('');
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/next/messages/typing'))).toBe(false);

  // Sending before the first read answers must not bring the other circle back.
  fetch.mockImplementation((_url, { method }) => method === 'POST'
    ? Promise.resolve(Response.json(message(7, 'me'))) : new Promise(() => {}));
  chat.send();
  await settle();
  expect(bodies()).toEqual(['m7']);
});
