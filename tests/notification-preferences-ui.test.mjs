import { isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// No screen renderer exists here, so hooks run in a tiny runtime and the tree is read directly.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
const web = vi.hoisted(() => ({ api: vi.fn() }));

/** The hooks these screens use, over the real module for everything else. */
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.every((value, index) => Object.is(value, after[index]));
  const mocked = {
    ...actual,
    useState: initial => {
      const held = slot(() => ({ value: initial }));

      return [held.value, next => { held.value = next; }];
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

  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Button: 'NativeButton',
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../packages/browser/api', () => ({
  api: web.api,
  feedback: () => 'Cannot reach the service.',
}));
vi.mock('../apps/web/features/notifications/browserPush', () => ({
  startBrowserPush: vi.fn(),
  stopBrowserPush: vi.fn(),
}));

import { MobilePreferences } from '../apps/mobile/features/auth/MobilePreferences';
import { Preferences } from '../apps/web/features/notifications/Preferences';

const hikers = '22222222-2222-4222-8222-222222222222';
const family = '33333333-3333-4333-8333-333333333333';
const left = '44444444-4444-4444-8444-444444444444';
const saved = { email: true, push: false, mutedGroupIds: [left, hikers] };
const circle = (id, name) => ({
  id, name, ownerId: id, currency: 'INR', status: 'active', memberCount: 2,
});

/** A pretend server, shared by both screens. */
let server;

beforeEach(() => {
  server = {
    stored: saved,
    failing: new Set(),
    puts: [],
    answer(path, method, body) {
      if (server.failing.has(method + ' ' + path)) throw new Error('offline');
      if (path === '/notifications/preferences' && method === 'PUT') {
        server.puts.push(body);
        server.stored = body;
      }
      if (path === '/notifications/preferences') return server.stored;
      if (path.includes('cursor=next')) return { items: [circle(family, 'Family')] };

      return { items: [circle(hikers, 'Hikers')], nextCursor: 'next' };
    },
  };
  web.api.mockImplementation(async (path, method = 'GET', body) => server.answer(path, method, body));
  vi.stubGlobal('fetch', vi.fn(async (url, options) => Response.json(server.answer(
    url.replace('https://gateway.example/v1', '').replace('?limit=20', '').replace('&', '?'),
    options.method,
    options.body && JSON.parse(options.body),
  ))));
});

afterEach(() => {
  hooks.slots = [];
  hooks.cleanups = [];
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** Mount one screen; `all` draws it again and lists every element, however deep. */
async function mount(draw) {
  function all() {
    hooks.cursor = 0;
    const found = [];
    const visit = node => {
      for (const item of [node].flat(5)) {
        if (!isValidElement(item)) continue;
        found.push(item);
        visit(typeof item.type === 'function' ? item.type(item.props) : item.props.children);
      }
    };
    visit(draw());

    return found;
  }

  all();
  await settle();

  return {
    all,
    text: () => all().flatMap(item => [item.props.children].flat(5))
      .filter(child => typeof child === 'string').join(' | '),
  };
}

const button = (view, label) => view.all().find(item =>
  item.type === 'button' && [item.props.children].flat().join('') === label);
const box = (view, name) => view.all().find(item =>
  item.type === 'label' && [item.props.children].flat().includes(name)).props.children[0].props;

describe('web notification settings', () => {
  const open = () => mount(() => Preferences());
  const channel = (view, name) =>
    view.all().find(item => item.type === 'select' && item.props.name === name).props;
  const submit = async view => {
    view.all().find(item => item.type === 'form').props.onSubmit({ preventDefault() {} });
    await settle();
  };

  it('shows the saved choices and every page of circles', async () => {
    const view = await open();

    expect(channel(view, 'email').value).toBe('on');
    expect(channel(view, 'push').value).toBe('off');
    expect(box(view, 'Hikers').checked).toBe(true);
    expect(box(view, 'Family').checked).toBe(false);
    expect(view.text()).toContain('1 muted circle is not in this list. It stays muted.');
    expect(button(view, 'Turn on notifications in this browser')).toBeDefined();
  });

  it('keeps the unlisted muted circle when it saves other changes', async () => {
    const view = await open();
    channel(view, 'push').onChange({ target: { value: 'on' } });
    box(view, 'Family').onChange({ target: { checked: true } });
    box(view, 'Hikers').onChange({ target: { checked: false } });
    await submit(view);

    expect(server.puts).toEqual([{ email: true, push: true, mutedGroupIds: [left, family] }]);
    expect(view.text()).toContain('Settings saved.');
  });

  it.each(['GET /notifications/preferences', 'GET /groups'])(
    'offers no way to save after %s fails, until a retry works',
    async request => {
      server.failing.add(request);
      const view = await open();

      expect(view.all().some(item => item.type === 'form')).toBe(false);
      expect(button(view, 'Save settings')).toBeUndefined();
      expect(view.text()).toContain('Your settings did not load, so they cannot be changed.');

      server.failing.clear();
      button(view, 'Try again').props.onClick();
      await settle();
      expect(channel(view, 'email').value).toBe('on');
      expect(server.puts).toEqual([]);
    },
  );

  it('treats an incomplete answer as a failed load instead of "off"', async () => {
    server.stored = { email: true };
    const view = await open();

    expect(view.all().some(item => item.type === 'form')).toBe(false);
  });

  it('keeps the changed choices after a failed save and sends one request per save', async () => {
    const view = await open();
    channel(view, 'email').onChange({ target: { value: 'off' } });
    server.failing.add('PUT /notifications/preferences');
    await submit(view);

    expect(channel(view, 'email').value).toBe('off');
    expect(view.text()).toContain('Your changes were not confirmed.');

    server.failing.clear();
    const { onSubmit } = view.all().find(item => item.type === 'form').props;
    onSubmit({ preventDefault() {} });
    onSubmit({ preventDefault() {} });
    await settle();
    expect(server.puts).toEqual([{ ...saved, email: false }]);
  });
});

describe('phone notification settings', () => {
  const controller = { sessionEpoch: 1, accessToken: async () => 'token' };
  const close = vi.fn();
  const saving = { current: false };
  const open = () => mount(() =>
    MobilePreferences({ controller, baseUrl: 'https://gateway.example/v1', close, saving }));
  const toggle = (view, label) => view.all().find(item =>
    item.type === 'Switch' && item.props.accessibilityLabel === label).props;
  const press = (view, title) => view.all().find(item =>
    item.type === 'NativeButton' && item.props.title === title)?.props.onPress;

  beforeEach(() => { controller.sessionEpoch = 1; });

  it('shows the saved choices without promising phone notices', async () => {
    const view = await open();

    expect(toggle(view, 'Email').value).toBe(true);
    expect(toggle(view, 'Browser notices').value).toBe(false);
    expect(toggle(view, 'Mute Hikers').value).toBe(true);
    expect(view.text()).toContain('does not show notices outside the app');

    press(view, 'Back to notifications')();
    expect(close).toHaveBeenCalledOnce();
  });

  it('saves with the member token and keeps the unlisted muted circle', async () => {
    const view = await open();
    toggle(view, 'Mute Hikers').onValueChange(false);
    press(view, 'Save settings')();
    await settle();

    expect(server.puts).toEqual([{ ...saved, mutedGroupIds: [left] }]);
    expect(fetch.mock.lastCall[1].headers.Authorization).toBe('Bearer token');
    expect(view.text()).toContain('Settings saved.');
  });

  it('waits for a save before it can be left', async () => {
    const view = await open();
    const back = () => view.all().find(item =>
      item.type === 'NativeButton' && item.props.title === 'Back to notifications').props.disabled;
    expect([back(), saving.current]).toEqual([false, false]);

    press(view, 'Save settings')();
    expect([back(), saving.current]).toEqual([true, true]);

    await settle();
    expect([back(), saving.current]).toEqual([false, false]);
  });

  it('cannot save after a failed load', async () => {
    server.failing.add('GET /notifications/preferences');
    const view = await open();

    expect(press(view, 'Save settings')).toBeUndefined();
    expect(view.all().some(item => item.type === 'Switch')).toBe(false);

    server.failing.clear();
    press(view, 'Try again')();
    await settle();
    expect(toggle(view, 'Email').value).toBe(true);
  });

  it('does not send one member\'s choices with another member\'s session', async () => {
    const view = await open();
    const save = press(view, 'Save settings');
    controller.sessionEpoch = 2;
    save();
    await settle();

    expect(server.puts).toEqual([]);
  });
});
