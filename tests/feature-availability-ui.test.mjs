import { createContext, createElement, isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
// Native map behavior has its own renderer tests; these tests exercise navigation.
vi.mock('../apps/mobile/GeographicMap', () => ({ GeographicMap: () => null }));

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [], contexts: new Map() }));
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.every((value, index) => Object.is(value, after[index]));
  return {
    ...actual,
    useState: initial => {
      const held = slot(() => ({ value: initial }));
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useContext: context => hooks.contexts.has(context) ? hooks.contexts.get(context) : context._currentValue,
    useRef: initial => slot(() => ({ current: initial })),
    useId: () => 'test-id',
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
vi.mock('react', reactMock);
vi.mock('react-dom', () => ({ createPortal: children => children }));
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator', BackHandler: { addEventListener: () => ({ remove() {} }) },
  Modal: 'Modal', Pressable: 'Pressable', ScrollView: 'ScrollView', StyleSheet: { create: value => value },
  Text: 'Text', View: 'View',
}));
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  ActivityIndicator: 'ActivityIndicator', BackHandler: { addEventListener: () => ({ remove() {} }) },
  Modal: 'Modal', Pressable: 'Pressable', ScrollView: 'ScrollView', StyleSheet: { create: value => value },
  Text: 'Text', View: 'View',
}));
vi.mock('../packages/browser/Workspace', async () => ({
  WorkspacePageVisible: createContext(true),
  WorkspacePollTarget: createContext(undefined),
}));
vi.mock('../apps/web/features/CallRinging', () => ({ useCallRinging: () => undefined }));
vi.mock('../packages/events-ui/api', () => ({
  createEventApi: () => ({ list: async () => ({ items: [] }), answer: async () => ({}) }),
}));
vi.mock('../packages/expenses-ui/api', () => ({
  createExpenseApi: () => ({ balances: async () => ({ currency: 'INR', balances: [] }) }),
}));

import { CircleLayout } from '../apps/web/features/CircleLayout';
import { PhoneCircleLayout } from '../apps/mobile/features/shell/PhoneCircleLayout';
import { PhoneShell } from '../apps/mobile/features/shell/phoneUi';
import { useFeatureAvailability } from '../packages/groups-ui/feature-availability';

afterEach(() => {
  hooks.slots = [];
  hooks.cleanups.forEach(cleanup => cleanup?.());
  hooks.cleanups = [];
  hooks.contexts.clear();
  vi.unstubAllGlobals();
});

const settle = async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
};

async function mount(draw) {
  function all() {
    hooks.cursor = 0;
    const found = [];
    const visit = node => {
      for (const item of [node].flat(6)) {
        if (!isValidElement(item)) continue;
        found.push(item);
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
  return { all, text: () => all().flatMap(item => [item.props.children].flat(6)).filter(value => typeof value === 'string').join('|') };
}

const session = { identity: { userId: 'member', sessionId: 'session' }, access: async () => 'member-token' };
const origins = Object.fromEntries(['calls', 'chat', 'events', 'expenses', 'location', 'media'].map(feature => [feature, 'https://gateway.test/']));
const group = { id: 'circle-1', name: 'Test circle', status: 'active', memberCount: 2, ownerId: 'member' };

function parts(availability, withSession = false) {
  return {
    session: withSession ? session : undefined,
    groups: [group], active: group, availability, people: [], busy: false, loaded: true,
    open() {}, status: null, invitations: null, create: null, join: null,
    chat: createElement('span', null, 'chat panel retained'), events: createElement('span', null, 'events panel retained'),
    polls: createElement('span', null, 'polls panel retained'), calls: createElement('span', null, 'calls panel retained'),
    money: createElement('span', null, 'money panel retained'), map: createElement('span', null, 'map panel retained'), members: null,
  };
}

describe('feature availability helper', () => {
  it('hides only a valid explicit off answer and keeps failed, missing, or malformed answers visible', async () => {
    let chatAnswer = 'off';
    let refresh = 0;
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (url.endsWith('/messages/availability')) {
        if (chatAnswer === 'failure') throw new TypeError('offline');
        return Response.json({ enabled: chatAnswer === 'off' ? false : true });
      }
      if (url.endsWith('/calls/availability')) return Response.json(null);
      if (url.endsWith('/events/availability')) return new Response('{}', { status: 503 });
      if (url.endsWith('/media/availability')) return Response.json([]);
      if (url.endsWith('/location/availability')) return Response.json({ enabled: 'false' });
      return Response.json({ enabled: true });
    }));
    const view = await mount(() => {
      const flags = useFeatureAvailability('circle-1', session, origins, refresh);
      return createElement('output', null, JSON.stringify(flags));
    });
    const flags = JSON.parse(view.text());
    expect(flags).toEqual({ calls: true, chat: false, events: true, expenses: true, location: true, media: true });
    expect(fetch.mock.calls.every(([url, options]) => options.credentials === 'omit' &&
      options.headers.Authorization === 'Bearer member-token' && !String(url).includes('//v1/'))).toBe(true);

    chatAnswer = 'failure';
    refresh++;
    view.all();
    await settle();
    expect(JSON.parse(view.text()).chat).toBe(true);
  });

  it('ignores a late credential result from the previous signed-in account', async () => {
    let releaseOld;
    let identity = { userId: 'old-member', sessionId: 'old-session' };
    const changingSession = {
      get identity() { return identity; },
      access: () => identity.userId === 'old-member'
        ? new Promise(resolve => { releaseOld = resolve; })
        : Promise.resolve('new-member-token'),
    };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: true })));
    let refresh = 0;
    const view = await mount(() => {
      const flags = useFeatureAvailability('circle-1', changingSession, origins, refresh);
      return createElement('output', null, JSON.stringify(flags));
    });

    identity = { userId: 'new-member', sessionId: 'new-session' };
    refresh++;
    view.all();
    await settle();
    releaseOld('old-member-token');
    await settle();
    expect(fetch.mock.calls.length).toBe(6);
    expect(fetch.mock.calls.every(([, options]) => options.headers.Authorization === 'Bearer new-member-token')).toBe(true);
  });

  it('rechecks immediately when the same forming circle becomes active', async () => {
    let status = 'forming';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: status === 'active' })));
    const view = await mount(() => createElement('output', null,
      JSON.stringify(useFeatureAvailability('circle', session, origins, 0, status))));
    expect(JSON.parse(view.text()).location).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(6);

    status = 'active';
    view.all();
    await settle();
    expect(JSON.parse(view.text()).location).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(12);
  });

  it('does not carry a prior circle result into another circle or accept its late reply', async () => {
    let groupId = 'old-circle';
    let resolveOld;
    let oldSignal;
    vi.stubGlobal('fetch', vi.fn((url, options) => {
      if (String(url).includes('/old-circle/')) {
        oldSignal = options.signal;
        if (String(url).endsWith('/messages/availability')) {
          return new Promise(resolve => { resolveOld = resolve; });
        }
      }
      return Promise.resolve(Response.json({ enabled: true }));
    }));
    let refresh = 0;
    const view = await mount(() => {
      const flags = useFeatureAvailability(groupId, session, origins, refresh);
      return createElement('output', null, JSON.stringify(flags));
    });

    groupId = 'new-circle';
    refresh++;
    view.all();
    await settle();
    expect(oldSignal.aborted).toBe(true);
    resolveOld(Response.json({ enabled: false }));
    await settle();
    expect(JSON.parse(view.text()).chat).toBe(true);
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/new-circle/'))).toBe(true);
  });
});

describe('web and phone circle feature navigation', () => {
  const on = { calls: true, chat: true, events: true, expenses: true, location: true, media: true };
  const disabled = { ...on, calls: false, chat: false, events: false, expenses: false, location: false, media: false };

  it('hides web tabs and CircleSummary shortcuts, redirects an open disabled tab, and keeps panels mounted', async () => {
    globalThis.document = { getElementById: () => null };
    const value = parts(disabled, true);
    let view = await mount(() => createElement(CircleLayout, value));
    expect(view.all().filter(node => node.props.role === 'tab').map(node => node.props.children)).toEqual(['Today', 'Members']);
    expect(view.all().some(node => node.props.className === 'circle-call')).toBe(false);
    expect(view.text()).toContain('chat panel retained');

    value.availability = on;
    view.all();
    view.all().find(node => node.props.role === 'tab' && node.props.children === 'Chat').props.onClick();
    view.all();
    value.availability = disabled;
    view.all();
    expect(view.all().find(node => node.props.role === 'tab' && node.props.children === 'Today').props['aria-selected']).toBe(true);
    expect(view.all().some(node => node.props.role === 'tab' && node.props.children === 'Chat')).toBe(false);
    expect(view.text()).not.toContain('Open the album');
    expect(view.text()).not.toContain('See who is sharing');
  });

  it('moves between the shown web tabs with the arrow, Home and End keys, skipping hidden ones', async () => {
    globalThis.document = { getElementById: () => null };
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    const view = await mount(() => createElement(CircleLayout, parts({ ...on, chat: false, media: false })));
    const tabs = () => view.all().filter(node => node.props.role === 'tab');
    const chosen = () => tabs().find(node => node.props['aria-selected']);
    const press = key => chosen().props.onKeyDown({ key, preventDefault() {} });
    const names = tabs().map(node => node.props.children);

    expect(names).not.toContain('Chat');
    for (const name of [...names.slice(1), names[0]]) {
      press('ArrowRight');
      expect(chosen().props.children).toBe(name);
    }
    press('End');
    expect(chosen().props.children).toBe(names.at(-1));
    press('Home');
    expect(chosen().props.children).toBe(names[0]);
    expect(tabs().filter(node => node.props.tabIndex === 0)).toHaveLength(1);
  });

  it('hides phone tabs and home shortcuts while preserving mounted panels', async () => {
    let bar;
    hooks.contexts.set(PhoneShell, { creating: false, setBar(next) { bar = next; } });
    const view = await mount(() => createElement('screen', null,
      createElement(PhoneCircleLayout, parts(disabled)), bar));
    expect(view.all().filter(node => node.type === 'Pressable' && node.props.accessibilityRole === 'tab')
      .map(node => node.props.children.props.children)).toEqual(['Today']);
    expect(view.text()).not.toContain('Group chat');
    expect(view.text()).not.toContain('Who is sharing');
    expect(view.text()).toContain('chat panel retained');
  });

  it('removes phone tabs from the bar when the check answers after the circle opened', async () => {
    let bar;
    hooks.contexts.set(PhoneShell, { creating: false, setBar(next) { bar = next; } });
    const value = parts(undefined);
    const view = await mount(() => createElement('screen', null, createElement(PhoneCircleLayout, value), bar));
    const tabs = () => view.all().filter(node => node.type === 'Pressable' && node.props.accessibilityRole === 'tab')
      .map(node => node.props.children.props.children);

    expect(tabs()).toContain('Chat');
    value.availability = disabled;
    view.all();
    expect(tabs()).toEqual(['Today']);
  });

  it('keeps an existing web call panel visible after Calls is disabled, then hides it when the call ends', async () => {
    globalThis.document = { getElementById: () => null };
    const value = parts(disabled);
    value.callActive = true;
    const view = await mount(() => createElement(CircleLayout, value));
    const callPanel = () => view.all().find(node => node.type === 'div' && node.props.className === 'circle-panel tab-call');

    expect(callPanel().props.hidden).toBe(false);
    expect(view.all().some(node => node.props.role === 'tab' && node.props.children === 'Call')).toBe(false);
    value.callActive = false;
    expect(callPanel().props.hidden).toBe(true);
  });

  it('keeps an existing phone call panel visible after Calls is disabled, then hides it when the call ends', async () => {
    hooks.contexts.set(PhoneShell, { creating: false, setBar() {} });
    const value = parts(disabled);
    value.callActive = true;
    const view = await mount(() => createElement(PhoneCircleLayout, value));
    const callPanel = () => view.all().find(node => node.type === 'View' && node.props.children === value.calls);
    const hidden = panel => panel.props.style.flat().some(style => style?.display === 'none');

    expect(hidden(callPanel())).toBe(false);
    value.callActive = false;
    expect(hidden(callPanel())).toBe(true);
  });
});
