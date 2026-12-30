import { createElement, isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// No screen renderer exists here, so hooks run in a tiny runtime and the tree is read directly.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [], contexts: new Map() }));
const web = vi.hoisted(() => ({ api: vi.fn() }));
const phonePush = vi.hoisted(() => ({
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  getLastNotificationResponseAsync: vi.fn(async () => null),
  clearLastNotificationResponseAsync: vi.fn(async () => {}),
  setNotificationChannelAsync: vi.fn(async () => {}),
  deleteNotificationChannelAsync: vi.fn().mockResolvedValue(undefined),
  AndroidAudioUsage: { NOTIFICATION_RINGTONE: 6 },
  requestPermissionsAsync: vi.fn(async () => ({ granted: false })),
  getPermissionsAsync: vi.fn(async () => ({ granted: false })),
  getDevicePushTokenAsync: vi.fn(async () => ({ data: 'device-token' })),
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
}));
const callPage = vi.hoisted(() => ({ covers: true, open: vi.fn() }));
const secureStore = vi.hoisted(() => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {}),
}));

/** The hooks these screens use, over the real module for everything else. */
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.every((value, index) => Object.is(value, after[index]));
  const mocked = {
    ...actual,
    useState: initial => {
      const held = slot(() => ({ value: initial }));

      return [held.value, next => {
        held.value = typeof next === 'function' ? next(held.value) : next;
      }];
    },
    useContext: context =>
      hooks.contexts.has(context) ? hooks.contexts.get(context) : context._currentValue,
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
  ActivityIndicator: 'ActivityIndicator',
  Button: 'NativeButton',
  Modal: 'Modal',
  Platform: { OS: 'android' },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: value => value },
  Switch: 'Switch',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../apps/mobile/node_modules/expo-notifications', () => phonePush);
vi.mock('../apps/mobile/node_modules/expo-secure-store', () => secureStore);
vi.mock('../apps/mobile/features/calls/incoming-call', () => ({
  callPageCoversApps: () => callPage.covers,
  openCallPageSettings: callPage.open,
}));
vi.mock('../packages/browser/api', async importOriginal => ({
  ...(await importOriginal()),
  api: web.api,
  feedback: () => 'Cannot reach the service.',
  onSessionEnd: () => () => {},
}));
vi.mock('../apps/web/features/notifications/browserPush', () => ({
  startBrowserPush: vi.fn(),
  stopBrowserPush: vi.fn(),
}));

import { MobilePreferences } from '../apps/mobile/features/auth/MobilePreferences';
import { MobileInbox } from '../apps/mobile/features/auth/MobileInbox';
import { PhoneNotifications } from '../apps/mobile/features/notifications/PhoneNotifications';
import { Inbox } from '../apps/web/features/notifications/Inbox';
import { Preferences } from '../apps/web/features/notifications/Preferences';
import { Family } from '../packages/groups-ui/Family';
import { NotificationLock } from '../packages/groups-ui/NotificationLock';
import { createFamilyApi } from '../packages/groups-ui/family-api';
import { HttpError } from '../packages/browser/api';
import { Workspace } from '../packages/browser/Workspace';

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
    circles: [circle(hikers, 'Hikers')],
    answer(path, method, body) {
      if (server.failing.has(method + ' ' + path)) throw new Error('offline');
      if (path === '/notifications/preferences' && method === 'PUT') {
        server.puts.push(body);
        server.stored = { ...body, ...(server.stored.lockedByParent && { lockedByParent: true }) };
      }
      if (path === '/notifications/preferences') return server.stored;
      if (path.includes('cursor=next')) return { items: [circle(family, 'Family')] };

      return { items: server.circles, nextCursor: 'next' };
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
  hooks.contexts = new Map();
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

        // A provider lends its value to everything inside it, then the outer value returns.
        const context = item.type._context ?? (item.type.$$typeof && item.type);
        const outer = new Map(hooks.contexts);
        if (context) hooks.contexts.set(context, item.props.value);
        visit(typeof item.type === 'function' ? item.type(item.props) : item.props.children);
        hooks.contexts = outer;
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

  it('locks only the channels and still saves circle muting without response metadata', async () => {
    server.stored = { ...saved, email: true, push: true, lockedByParent: true };
    const view = await open();
    expect(view.text()).toContain('Locked by your parent');
    expect(channel(view, 'email').disabled).toBe(true);
    expect(channel(view, 'push').disabled).toBe(true);
    channel(view, 'email').onChange({ target: { value: 'off' } });
    expect(channel(view, 'email').value).toBe('on');
    box(view, 'Family').onChange({ target: { checked: true } });
    await submit(view);
    expect(server.puts).toEqual([{ email: true, push: true, mutedGroupIds: [left, hikers, family] }]);
    expect(view.text()).toContain('Locked by your parent');
  });
  it('explains a parent lock that arrives just before saving, without relabeling other refusals', async () => {
    const view = await open();
    web.api.mockRejectedValueOnce(new HttpError(403, 'PARENT_NOTIFICATION_LOCKED'));
    await submit(view);
    expect(view.text()).toContain('Locked by your parent');
    web.api.mockRejectedValueOnce(new HttpError(403));
    await submit(view);
    expect(view.text()).toContain('Your changes were not confirmed. Cannot reach the service.');
    expect(view.text()).not.toContain('Your changes were not confirmed. Locked by your parent');
  });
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

describe('web notification settings inside the workspace', () => {
  const pages = { Home: 'Welcome', Inbox: createElement(Inbox) };
  const open = () => mount(() => createElement(Workspace, { pages }));
  const select = (view, name) => view.all().find(item =>
    item.type === 'select' && item.props.name === name)?.props;
  const requests = () => web.api.mock.calls.map(([path, method = 'GET']) => method + ' ' + path);
  const loads = () => requests().filter(request => request === 'GET /notifications/preferences').length;
  const submit = view => view.all().find(item => item.type === 'form').props.onSubmit({ preventDefault() {} });

  /** Press a menu button, let the screen react, and wait for its answers. */
  async function go(view, page) {
    view.all().find(item =>
      item.type === 'button' && 'aria-pressed' in item.props && item.props.children[0] === page).props.onClick();
    view.all();
    await settle();
  }

  it('loads on opening, not at sign-in and not on every draw', async () => {
    const view = await open();
    view.all();
    await settle();
    expect(requests()).toEqual([]);

    await go(view, 'Inbox');
    expect(loads()).toBe(1);
    expect(requests().filter(request => request === 'GET /notifications')).toHaveLength(1);
    expect(select(view, 'email').value).toBe('on');

    await go(view, 'Home');
    expect(loads()).toBe(1);
    await go(view, 'Inbox');
    expect(requests().filter(request => request === 'GET /notifications')).toHaveLength(2);
  });

  it('shows a new circle and phone changes on the second visit and keeps the inbox list', async () => {
    const answer = server.answer;
    server.answer = (path, ...rest) => path === '/notifications'
      ? { items: [{ id: 'n1', kind: 'test', title: 'A loaded update', read: false, createdAt: '2026-12-27T09:00:00Z' }] }
      : answer(path, ...rest);
    const view = await open();
    await go(view, 'Inbox');
    await settle();
    await go(view, 'Home');

    server.circles = [...server.circles, circle('new', 'Book club')];
    server.stored = { ...saved, push: true };
    await go(view, 'Inbox');

    expect(box(view, 'Book club').checked).toBe(false);
    expect(select(view, 'push').value).toBe('on');
    expect(view.text()).toContain('A loaded update');
    expect(requests().filter(request => request === 'GET /notifications')).toHaveLength(2);
  });

  it('queues an inbox refresh when it reopens during mark-all-read', async () => {
    server.answer = (path, method) => {
      if (path === '/notifications' && method === 'GET') return {
        items: [{ id: 'n1', kind: 'test', title: 'Unread update', read: false, createdAt: '2026-12-27T09:00:00Z' }],
      };
      return undefined;
    };
    const view = await open();
    await go(view, 'Inbox');
    expect(view.text()).toContain('Unread update');

    let finish;
    const held = new Promise(resolve => { finish = resolve; });
    web.api.mockImplementation(async (path, method = 'GET', body) => {
      if (method === 'PUT') await held;
      return server.answer(path, method, body);
    });
    button(view, 'Mark all as read').props.onClick();
    await settle();
    await go(view, 'Home');
    await go(view, 'Inbox');
    expect(requests().filter(request => request === 'GET /notifications')).toHaveLength(1);

    finish();
    await settle();
    await settle();
    expect(requests().filter(request => request === 'GET /notifications')).toHaveLength(2);
    expect(view.text()).toContain('Read');
  });

  it('ignores an Inbox response from the previous signed-in session', async () => {
    let sessionKey = 'member-a/session-1';
    let releaseOld;
    web.api.mockImplementation(path => {
      if (path !== '/notifications') return server.answer(path);
      if (sessionKey === 'member-a/session-1') {
        return new Promise(resolve => { releaseOld = resolve; });
      }
      return Promise.resolve({ items: [{ id: 'new-account-item', title: 'New account update', read: false, createdAt: '2026-12-27T09:00:00Z' }] });
    });
    const pages = () => ({ Home: 'Welcome', Inbox: createElement(Inbox, { sessionKey }) });
    const view = await mount(() => createElement(Workspace, { pages: pages() }));
    await go(view, 'Inbox');

    sessionKey = 'member-b/session-2';
    view.all();
    await settle();
    releaseOld({ items: [{ id: 'old-account-item', title: 'Old account update', read: false, createdAt: '2026-12-27T09:00:00Z' }] });
    await settle();

    expect(view.text()).toContain('New account update');
    expect(view.text()).not.toContain('Old account update');
  });

  it('keeps an unsaved change over a visit elsewhere, with new circles and other phone changes', async () => {
    const view = await open();
    await go(view, 'Inbox');
    select(view, 'email').onChange({ target: { value: 'off' } });
    box(view, 'Hikers').onChange({ target: { checked: false } });
    await go(view, 'Home');

    server.circles = [...server.circles, circle('new', 'Book club')];
    server.stored = { ...saved, push: true, mutedGroupIds: [left, hikers, family] };
    await go(view, 'Inbox');
    expect(select(view, 'email').value).toBe('off');
    expect(box(view, 'Book club').checked).toBe(false);

    submit(view);
    await settle();
    expect(server.puts).toEqual([{ email: false, push: true, mutedGroupIds: [left, family] }]);
  });

  it('replaces unsaved off channels when a parent locks, retaining draft circle mutes', async () => {
    const view = await open();
    await go(view, 'Inbox');
    select(view, 'email').onChange({ target: { value: 'off' } });
    box(view, 'Family').onChange({ target: { checked: true } });
    await go(view, 'Home');
    server.stored = { ...saved, email: true, push: true, lockedByParent: true };
    await go(view, 'Inbox');
    expect(select(view, 'email').value).toBe('on');
    expect(select(view, 'push').value).toBe('on');
    expect(select(view, 'email').disabled).toBe(true);
    expect(box(view, 'Family').checked).toBe(true);
    submit(view);
    await settle();
    expect(server.puts).toEqual([{ email: true, push: true, mutedGroupIds: [left, hikers, family] }]);
  });
  it('keeps unsaved changes when a second load fails, but hides an unchanged form', async () => {
    const view = await open();
    await go(view, 'Inbox');
    select(view, 'email').onChange({ target: { value: 'off' } });
    await go(view, 'Home');
    server.failing.add('GET /groups');
    await go(view, 'Inbox');
    expect(select(view, 'email').value).toBe('off');
    expect(view.text()).toContain('Your unsaved changes are still here.');

    select(view, 'email').onChange({ target: { value: 'on' } });
    await go(view, 'Home');
    await go(view, 'Inbox');
    expect(select(view, 'email')).toBeUndefined();
    expect(button(view, 'Try again')).toBeDefined();
  });

  it('reports a save that failed while the member was on another page', async () => {
    const view = await open();
    await go(view, 'Inbox');
    select(view, 'email').onChange({ target: { value: 'off' } });
    server.failing.add('PUT /notifications/preferences');
    submit(view);
    await go(view, 'Home');
    await go(view, 'Inbox');

    expect(select(view, 'email').value).toBe('off');
    expect(view.text()).toContain('Your changes were not confirmed.');
  });

  it('waits for a running save before it loads again', async () => {
    const view = await open();
    await go(view, 'Inbox');
    select(view, 'email').onChange({ target: { value: 'off' } });

    let finish;
    const held = new Promise(resolve => { finish = resolve; });
    web.api.mockImplementation(async (path, method = 'GET', body) => {
      if (method === 'PUT') await held;
      return server.answer(path, method, body);
    });
    submit(view);
    await go(view, 'Home');
    server.circles = [...server.circles, circle('new', 'Book club')];
    await go(view, 'Inbox');
    expect(loads()).toBe(1);
    expect(view.text()).toContain('Saving…');

    finish();
    await settle();
    view.all();
    await settle();
    expect(loads()).toBe(2);
    expect(select(view, 'email').value).toBe('off');
    expect(box(view, 'Book club')).toBeDefined();
    expect(view.text()).toContain('Settings saved.');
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
  /** A phone button is a Pressable whose label is the text inside it. */
  const button = (view, title) => view.all().find(item =>
    item.type === 'Pressable' && item.props.children?.props?.children === title)?.props;
  const press = (view, title) => button(view, title)?.onPress;

  beforeEach(() => { controller.sessionEpoch = 1; });

  it('shows the parent lock and leaves circle mute controls usable on the phone', async () => {
    server.stored = { ...saved, email: true, push: true, lockedByParent: true };
    const view = await open();
    expect(view.text()).toContain('Locked by your parent');
    expect(toggle(view, 'Email').disabled).toBe(true);
    expect(toggle(view, 'Browser and phone notices').disabled).toBe(true);
    expect(toggle(view, 'Mute Hikers').disabled).toBe(false);
    toggle(view, 'Email').onValueChange(false);
    expect(toggle(view, 'Email').value).toBe(true);
    toggle(view, 'Mute Hikers').onValueChange(false);
    press(view, 'Save settings')();
    await settle();
    expect(server.puts).toEqual([{ email: true, push: true, mutedGroupIds: [left] }]);
  });
  it('explains the server parent-lock code when the lock arrives during a phone visit', async () => {
    const view = await open();
    fetch.mockResolvedValueOnce(Response.json({ code: 'PARENT_NOTIFICATION_LOCKED' }, { status: 403 }));
    press(view, 'Save settings')();
    await settle();
    expect(view.text()).toContain('Locked by your parent');
  });
  it('shows the saved choices and where notices arrive', async () => {
    const view = await open();

    expect(toggle(view, 'Email').value).toBe(true);
    expect(toggle(view, 'Browser and phone notices').value).toBe(false);
    expect(toggle(view, 'Mute Hikers').value).toBe(true);
    expect(view.text()).toContain('browsers and Android phones where you turned them on');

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
    const back = () => button(view, 'Back to notifications').disabled;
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

  it('keeps tap and logout listeners mounted while notification settings are hidden', async () => {
    let visible = false;
    let tap;
    let beforeLogout;
    const openInbox = vi.fn();
    const remove = vi.fn();
    const removeTap = vi.fn();
    const logoutToken = 'x.' + btoa(JSON.stringify({
      sub: 'member-1', sid: 'session-1', email: 'member@example.test', exp: 1,
    })) + '.x';
    const controller = {
      sessionEpoch: 1,
      accessToken: async () => logoutToken,
      onBeforeLogout: listener => { beforeLogout = listener; return remove; },
    };
    secureStore.getItemAsync.mockResolvedValue('device-registration-1');
    phonePush.getLastNotificationResponseAsync.mockResolvedValueOnce({
      notification: { request: { content: { data: { kind: 'inbox' } } } },
    });
    phonePush.addNotificationResponseReceivedListener.mockImplementation(listener => {
      tap = listener;
      return { remove: removeTap };
    });
    const view = await mount(() => PhoneNotifications({
      controller,
      baseUrl: 'https://gateway.example/v1',
      openInbox,
      visible,
    }));

    expect(view.all().filter(item => item.type === 'Pressable')).toHaveLength(0);
    expect(phonePush.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(phonePush.addNotificationResponseReceivedListener).toHaveBeenCalledTimes(1);

    visible = true;
    expect(view.all().filter(item => item.type === 'Pressable')).toHaveLength(2);
    visible = false;
    expect(view.all().filter(item => item.type === 'Pressable')).toHaveLength(0);

    tap({ notification: { request: { content: { data: { kind: 'inbox' } } } } });
    await beforeLogout();
    for (const cleanup of hooks.cleanups) cleanup?.();

    expect(openInbox).toHaveBeenCalledTimes(2);
    expect(phonePush.clearLastNotificationResponseAsync).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(removeTap).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/notifications/devices/device-registration-1'),
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ Authorization: 'Bearer ' + logoutToken }) }),
    );
    expect(secureStore.deleteItemAsync).toHaveBeenCalledOnce();
    expect(phonePush.addNotificationResponseReceivedListener).toHaveBeenCalledTimes(1);
    expect(phonePush.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('requests OS notification permission only after the visible opt-in button is pressed', async () => {
    const view = await mount(() => PhoneNotifications({
      controller: {
        sessionEpoch: 1,
        accessToken: async () => 'phone-token',
        onBeforeLogout: () => vi.fn(),
      },
      baseUrl: 'https://gateway.example/v1',
      openInbox: vi.fn(),
      visible: true,
    }));
    const pill = label => view.all().find(item =>
      item.type === 'Pressable' && item.props.accessibilityLabel === label);
    const enable = pill('Turn on phone notifications');

    expect(phonePush.requestPermissionsAsync).not.toHaveBeenCalled();
    enable.props.onPress();
    expect(pill('Turn on phone notifications').props.disabled).toBe(true);
    expect(pill('Turn off phone notifications').props.disabled).toBe(true);
    await settle();

    expect(phonePush.requestPermissionsAsync).toHaveBeenCalledOnce();
    expect(pill('Turn on phone notifications').props.disabled).toBe(false);
  });
});

describe('the question about notices after signing in', () => {
  const question = 'Get calls and notices on this phone?';
  const tokenOf = (userId, sessionId) => 'x.' + btoa(JSON.stringify({
    sub: userId, sid: sessionId, email: userId + '@example.test', exp: 1,
  })) + '.x';
  let store;
  let calls;
  let home;

  beforeEach(() => {
    store = new Map();
    calls = [];
    home = true;
    secureStore.getItemAsync.mockImplementation(async key => store.get(key) ?? null);
    secureStore.setItemAsync.mockImplementation(async (key, value) => { store.set(key, value); });
    secureStore.deleteItemAsync.mockImplementation(async key => { store.delete(key); });
    phonePush.requestPermissionsAsync.mockResolvedValue({ granted: true });
    phonePush.getPermissionsAsync.mockResolvedValue({ granted: true });
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      calls.push([options.method, url.split('/devices/')[1]]);
      return new Response(null, { status: 204 });
    }));
  });

  async function signIn(userId, sessionId) {
    hooks.slots = [];
    hooks.cleanups = [];
    let logout;
    const openInbox = vi.fn();
    const controller = {
      sessionEpoch: 1,
      accessToken: async () => tokenOf(userId, sessionId),
      onBeforeLogout: listener => { logout = listener; return vi.fn(); },
    };
    const view = await mount(() => PhoneNotifications({
      controller,
      baseUrl: 'https://gateway.example/v1',
      openInbox,
      visible: false,
      home,
    }));
    view.all();
    await settle();
    const pill = label => view.all().find(item =>
      item.type === 'Pressable' && item.props.accessibilityLabel === label);
    return { view, press: async label => { pill(label).props.onPress(); await settle(); }, logout: () => logout() };
  }

  it('asks on the list of circles only, and asks Android only after "Turn on"', async () => {
    home = false;
    expect((await signIn('one', 's1')).view.text()).not.toContain(question);

    home = true;
    const { view, press } = await signIn('one', 's1');
    expect(view.text()).toContain(question);
    expect(phonePush.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(calls).toEqual([]);

    await press('Turn on');
    expect(phonePush.requestPermissionsAsync).toHaveBeenCalledOnce();
    expect(calls.map(([method]) => method)).toEqual(['PUT']);
    expect(view.text()).not.toContain(question);
  });

  it('stays quiet after "Not now" until the next sign-in, and frees the phone from an earlier member', async () => {
    const { view, press } = await signIn('one', 's1');
    await press('Not now');
    expect(view.text()).not.toContain(question);
    expect(phonePush.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(calls.map(([method]) => method)).toEqual(['PUT', 'DELETE']);
    expect(calls[0][1]).toBe(calls[1][1]);

    expect((await signIn('one', 's1')).view.text()).not.toContain(question);
    expect((await signIn('one', 's2')).view.text()).toContain(question);
  });

  it('renews the phone without a question when this member had turned notices on', async () => {
    await (await signIn('one', 's1')).press('Turn on');
    await (await signIn('two', 's2')).press('Turn on');
    const first = calls[0][1];

    const { view, logout } = await signIn('one', 's3');
    expect(view.text()).not.toContain(question);
    expect(calls.at(-1)).toEqual(['PUT', first]);

    await logout();
    expect(calls.at(-1)).toEqual(['DELETE', first]);
    expect((await signIn('one', 's4')).view.text()).toContain(question);
  });

  it('offers the call page over other apps once, after notices are on', async () => {
    const cover = 'Show the call page over other apps?';
    callPage.covers = false;
    try {
      const { view, press } = await signIn('one', 's1');
      expect(view.text()).not.toContain(cover);
      await press('Turn on');
      expect(view.text()).toContain(cover);
      await press('Open phone settings');
      expect(callPage.open).toHaveBeenCalledOnce();
      expect(view.text()).not.toContain(cover);

      expect((await signIn('one', 's1')).view.text()).not.toContain(cover);
      expect((await signIn('one', 's2')).view.text()).toContain(cover);
      callPage.covers = true;
      expect((await signIn('one', 's3')).view.text()).not.toContain(cover);
    } finally {
      callPage.covers = true;
    }
  });

  it('keeps the question and explains when Android refuses', async () => {
    phonePush.requestPermissionsAsync.mockResolvedValue({ granted: false });
    const { view, press } = await signIn('one', 's1');
    await press('Turn on');
    expect(view.text()).toContain('Notification permission was denied.');
    expect(view.text()).toContain(question);
    expect(calls).toEqual([]);
  });
});

describe('shared parent notification controls', () => {
  const childId = '55555555-5555-4555-8555-555555555555';
  const session = {
    identity: { userId: 'parent', sessionId: 'parent-session' },
    access: async () => 'parent-token',
  };
  const Button = ({ label, press, disabled }) => createElement('FamilyButton', { label, press, disabled });
  const Line = ({ text }) => createElement('FamilyLine', null, text);
  const lockButton = (view, label) => view.all().find(item =>
    item.type === 'FamilyButton' && item.props.label === label)?.props;
  async function open() {
    const view = await mount(() => Family({
      origin: 'https://groups.example', notificationsOrigin: 'https://notices.example',
      session, Button, Line, embedded: true,
    }));
    view.all();
    await settle();
    return view;
  }
  function respond(lock) {
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      if (url.endsWith('/v1/groups/children')) {
        return Response.json({ items: [{ id: childId, displayName: 'Synthetic teen', groups: [] }] });
      }
      if (url.includes('/parent-payment-requests')) return Response.json({ items: [] });
      if (url.endsWith('/parent-lock')) return lock(options);
      throw Error('Unexpected fixture route');
    }));
  }

  it('changes only my switch and still shows another parent keeping the lock on', async () => {
    respond(options => Response.json(options.method === 'GET'
      ? { enabledByMe: false, enabled: false }
      : { enabledByMe: options.method === 'PUT', enabled: true }));
    const view = await open();
    lockButton(view, 'Lock email and push preferences on').press();
    await settle();
    expect(lockButton(view, 'Unlock email and push preferences')).toBeDefined();
    lockButton(view, 'Unlock email and push preferences').press();
    await settle();
    expect(lockButton(view, 'Lock email and push preferences on')).toBeDefined();
    expect(view.text()).toContain('Another parent still keeps email and push preferences on.');
    const changes = fetch.mock.calls.filter(([, options]) => ['PUT', 'DELETE'].includes(options.method));
    expect(changes.map(([, options]) => options.method)).toEqual(['PUT', 'DELETE']);
    for (const [url, options] of changes) {
      expect(url).toBe('https://notices.example/v1/notifications/children/' + childId + '/parent-lock');
      expect(options.headers.Authorization).toBe('Bearer parent-token');
    }
  });

  it('replaces the loading message with the current lock state after a successful check', async () => {
    respond(() => Response.json({ enabledByMe: true, enabled: true }));
    const view = await open();
    await settle();
    expect(view.text()).not.toContain('Checking notification lock');
    expect(view.text()).toContain('Email and push preferences are locked on.');
    expect(lockButton(view, 'Unlock email and push preferences')).toBeDefined();
  });

  it('does not show an unlocked state or allow toggling when the check fails', async () => {
    respond(() => Response.json({ code: 'IDENTITY_UNAVAILABLE' }, { status: 503 }));
    const view = await open();
    expect(lockButton(view, 'Lock email and push preferences on')).toBeUndefined();
    expect(lockButton(view, 'Unlock email and push preferences')).toBeUndefined();
    expect(view.text()).not.toContain('preferences are not locked');
    expect(view.text()).toMatch(/could not|unavailable/i);
  });
});
describe('parent lock session changes', () => {
  it('drops an old toggle response and permits the next parent to use their own switch', async () => {
    let finish;
    let sessionKey = 'first-parent';
    let api = {
      notificationLock: async () => ({ enabledByMe: false, enabled: false }),
      setNotificationLock: () => new Promise(resolve => { finish = resolve; }),
    };
    const Button = props => createElement('LockButton', props);
    const Line = ({ text }) => createElement('LockLine', null, text);
    const view = await mount(() => NotificationLock({
      childId: 'teen', childName: 'Synthetic teen', sessionKey, api, Button, Line,
    }));
    const toggle = () => view.all().find(item => item.type === 'LockButton')?.props;
    toggle().press();
    expect(toggle().disabled).toBe(true);
    sessionKey = 'second-parent';
    api = {
      notificationLock: async () => ({ enabledByMe: false, enabled: false }),
      setNotificationLock: async () => ({ enabledByMe: true, enabled: true }),
    };
    view.all();
    await settle();
    expect(toggle().disabled).toBe(false);
    finish({ enabledByMe: true, enabled: true });
    await settle();
    expect(toggle().label).toBe('Lock email and push preferences on');
  });

  it('does not send an old child action with credentials obtained after an account change', async () => {
    let finish;
    const session = {
      identity: { userId: 'first-parent', sessionId: 'first-session' },
      access: () => new Promise(resolve => { finish = resolve; }),
    };
    const send = vi.fn();
    const api = createFamilyApi({ origin: 'https://groups.example', session, fetch: send });
    const change = api.setNotificationLock('old-child', true);
    session.identity = { userId: 'second-parent', sessionId: 'second-session' };
    finish('second-parent-token');
    await expect(change).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('phone notification inbox', () => {
  const action = (view, label) => view.all().find(item =>
    item.type === 'Pressable' && item.props.accessibilityLabel === label)?.props;

  function mobileController(accessToken = async () => 'phone-token') {
    return { sessionEpoch: 1, accessToken };
  }

  function mobileInbox(controller) {
    return mount(() => MobileInbox({
      controller,
      baseUrl: 'https://gateway.example/v1',
      close: vi.fn(),
      openSettings: vi.fn(),
    }));
  }

  it('loads the first page automatically when the screen opens', async () => {
    const notice = { id: '11111111-1111-4111-8111-111111111111', kind: 'test', title: 'Phone update', read: false, createdAt: '2026-12-27T09:00:00Z' };
    const transport = vi.fn(async () => Response.json({ items: [notice] }));
    vi.stubGlobal('fetch', transport);

    const view = await mobileInbox(mobileController());
    await settle();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1].headers.Authorization).toBe('Bearer phone-token');
    expect(view.text()).toContain('Phone update');
    expect(action(view, 'Refresh inbox').disabled).toBe(false);
  });

  it('allows retry after the automatic first request fails', async () => {
    const transport = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal('fetch', transport);
    const view = await mobileInbox(mobileController());
    await settle();

    expect(view.text()).toContain('Cannot load notifications');
    action(view, 'Load inbox').onPress();
    await settle();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(view.text()).toContain('You’re all caught up');
  });

  it('does not send an old account request after access-token lookup resolves late', async () => {
    let releaseOld;
    let calls = 0;
    const controller = mobileController(async () => {
      calls++;
      if (calls === 1) return new Promise(resolve => { releaseOld = resolve; });
      return 'new-account-token';
    });
    const transport = vi.fn(async () => Response.json({ items: [] }));
    vi.stubGlobal('fetch', transport);
    const view = await mobileInbox(controller);

    controller.sessionEpoch = 2;
    view.all();
    await settle();
    releaseOld('old-account-token');
    await settle();

    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1].headers.Authorization).toBe('Bearer new-account-token');
  });

  it('ignores an old Mark read handler after the session epoch changes', async () => {
    const token = vi.fn(async () => 'phone-token');
    const controller = mobileController(token);
    const notice = { id: '11111111-1111-4111-8111-111111111111', kind: 'test', title: 'Old account notice', read: false, createdAt: '2026-12-27T09:00:00Z' };
    const transport = vi.fn(async () => Response.json({ items: [notice] }));
    vi.stubGlobal('fetch', transport);
    const view = await mobileInbox(controller);
    await settle();
    const oldMarkRead = action(view, 'Mark Old account notice as read').onPress;
    const requestsBefore = transport.mock.calls.length;

    controller.sessionEpoch++;
    oldMarkRead();
    await settle();

    expect(transport.mock.calls).toHaveLength(requestsBefore);
    expect(token).toHaveBeenCalledTimes(1);

    view.all();
    await settle();
    expect(transport.mock.calls).toHaveLength(requestsBefore + 1);
    expect(token).toHaveBeenCalledTimes(2);
  });

  it('stops mark-all-read before sending to another account', async () => {
    let controller;
    const notice = (id, title) => ({ id, kind: 'test', title, read: false, createdAt: '2026-12-27T09:00:00Z' });
    const transport = vi.fn(async url => {
      if (String(url).includes('/notifications/') && String(url).endsWith('/read')) {
        controller.sessionEpoch++;
        return new Response(null, { status: 204 });
      }
      return Response.json({ items: [
        notice('11111111-1111-4111-8111-111111111111', 'First update'),
        notice('22222222-2222-4222-8222-222222222222', 'Second update'),
      ] });
    });
    vi.stubGlobal('fetch', transport);
    controller = mobileController();
    const view = await mobileInbox(controller);
    await settle();

    action(view, 'Mark all as read').onPress();
    await settle();
    expect(transport.mock.calls.filter(([url]) => String(url).endsWith('/read'))).toHaveLength(1);
  });
});
