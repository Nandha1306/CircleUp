import { createElement, isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The existing preference UI tests use this small hook runtime too; no native SDK is started.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
const web = vi.hoisted(() => ({ api: vi.fn() }));
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = create => (hooks.slots[hooks.cursor++] ??= create());
  const same = (before, after) => before?.length === after.length &&
    before.every((value, index) => Object.is(value, after[index]));
  const mocked = {
    ...actual,
    useState: initial => {
      const held = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useContext: context => context._currentValue,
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
  mocked.useLayoutEffect = mocked.useEffect;
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Text: 'Text', TextInput: 'TextInput', View: 'View', Pressable: 'Pressable',
  ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator', StyleSheet: { create: styles => styles },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
}));
// The photo part loads Expo, which cannot run in Node.
vi.mock('../apps/mobile/features/ChatPhoto', () => ({ ChatPhoto: () => null, PhotoDraft: () => null }));
vi.mock('../packages/browser/api', async importOriginal => ({
  ...(await importOriginal()), api: web.api, feedback: () => 'Service unavailable.',
}));
// The hook runtime walks dialog children directly instead of mounting a DOM modal.
vi.mock('../packages/browser/ui', async importOriginal => ({
  ...(await importOriginal()), Dialog: ({ children }) => children,
}));

import { Rules } from '../apps/admin/features/policies/Rules';
import { Editor } from '../apps/admin/features/policies/Editor';
import { GroupChat as WebChat } from '../apps/web/features/GroupChat';
import { GroupChat as PhoneChat } from '../apps/mobile/features/GroupChat';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node?.props ? textOf(node.props.children) : '';
}
async function mount(draw) {
  function all() {
    hooks.cursor = 0;
    const found = [];
    function visit(node) {
      for (const item of [node].flat(5)) {
        if (!isValidElement(item)) continue;
        found.push(item);
        visit(typeof item.type === 'function' ? item.type(item.props) : item.props.children);
      }
    }
    visit(draw());
    return found;
  }
  all();
  await settle();
  return { all, text: () => all().flatMap(item => [item.props.children].flat(5))
    .filter(child => typeof child === 'string').join(' | ') };
}
const button = (view, name) => view.all().find(item =>
  ['button', 'Pressable'].includes(item.type) && textOf(item) === name)?.props;
const press = (view, name) => {
  const props = button(view, name);
  if (!props) throw Error('Missing button: ' + name);
  return (props.onClick ?? props.onPress)();
};

beforeEach(() => { web.api.mockReset(); });
afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup?.());
  hooks.slots = [];
  hooks.cleanups = [];
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const groupValues = { groupMin: 2, groupMax: 20, joinAgeMin: 13, joinAgeMax: 120, chatEnabled: true };
const organization = '11111111-1111-4111-8111-111111111111';
function policyServer() {
  web.api.mockImplementation(async (path, method = 'GET', body) => {
    if (method === 'PUT') return { scope: body.scope, version: 'v2', values: body.values };
    if (path === '/admin/regions') return { items: [{ code: 'IN', name: 'India' }] };
    if (path === '/admin/organizations') return { items: [{ id: organization, name: 'Synthetic school' }] };
    const url = new URL('https://admin.example' + path);
    const domain = url.pathname.split('/').at(-1);
    const scope = {
      type: url.searchParams.get('scopeType'),
      ...(url.searchParams.has('scopeId') ? { id: url.searchParams.get('scopeId') } : {}),
    };
    return { scope, version: 'v1', values: domain === 'groups' ? groupValues : {
      enabled: true, registrationAgeMin: 13, registrationAgeMax: 120,
      imageMaxBytes: 10000000, groupStorageMaxBytes: 100000000,
      callMaxParticipants: 4, callMaxSeconds: 600, maxShareSeconds: 3600, pinLifetimeSeconds: 3600,
    } };
  });
}
const switchOf = (view, label) => view.all().find(item =>
  item.type === 'input' && item.props['aria-label'] === label)?.props;

describe('admin chat policy controls', () => {
  it.each(['global', 'region:IN', 'organization:' + organization])(
    'saves chatEnabled with numeric rules intact for %s', async chosen => {
      policyServer();
      const view = await mount(() => createElement(Rules));
      if (chosen !== 'global') {
        view.all().find(item => item.type === 'select' && item.props.value === 'global')
          .props.onChange({ target: { value: chosen } });
        await settle();
      }
      const chat = switchOf(view, 'Chat');
      expect(chat.checked).toBe(true);
      expect(chat.disabled).toBe(false);
      chat.onChange({ target: { checked: false } });
      view.all().find(item => item.type === 'input' && item.props.maxLength === 400)
        .props.onChange({ target: { value: 'Synthetic policy check' } });
      press(view, 'Make live now');
      await settle();
      press(view, 'Yes, make live');
      await settle();
      const writes = web.api.mock.calls.filter(([, method]) => method === 'PUT');
      expect(writes).toHaveLength(1);
      expect(writes[0][0]).toBe('/admin/policies/groups');
      expect(writes[0][2].values).toEqual({ ...groupValues, chatEnabled: false });
      const [type, id] = chosen.split(':');
      expect(writes[0][2].scope).toEqual({ type, ...(id ? { id } : {}) });
    },
  );

  it('keeps the existing enabled switches separate from Groups chatEnabled', async () => {
    policyServer();
    const view = await mount(() => createElement(Rules));
    switchOf(view, 'Chat').onChange({ target: { checked: false } });
    switchOf(view, 'Location').onChange({ target: { checked: false } });
    view.all().find(item => item.type === 'input' && item.props.maxLength === 400)
      .props.onChange({ target: { value: 'Synthetic two-service check' } });
    press(view, 'Make live now');
    await settle();
    press(view, 'Yes, make live');
    await settle();
    const writes = web.api.mock.calls.filter(([, method]) => method === 'PUT');
    expect(writes.map(([path]) => path).sort()).toEqual(['/admin/policies/groups', '/admin/policies/location']);
    expect(writes.find(([path]) => path.endsWith('/groups'))[2].values)
      .toEqual({ ...groupValues, chatEnabled: false });
    const location = writes.find(([path]) => path.endsWith('/location'))[2].values;
    expect(location.enabled).toBe(false);
    expect(location).not.toHaveProperty('chatEnabled');
  });

  it('edits the boolean in the single-service Groups editor without coercing limits', async () => {
    policyServer();
    const view = await mount(() => createElement(Editor, { domain: 'groups' }));
    view.all().find(item => item.type === 'form').props.onSubmit({ preventDefault() {} });
    await settle();
    const chat = view.all().find(item => item.type === 'input' && item.props.type === 'checkbox');
    expect(chat.props.checked).toBe(true);
    chat.props.onChange({ target: { checked: false } });
    view.all().find(item => item.type === 'input' && item.props.maxLength === 400)
      .props.onChange({ target: { value: 'Synthetic single-service check' } });
    view.all().filter(item => item.type === 'form')[1].props.onSubmit({ preventDefault() {} });
    await settle();
    const write = web.api.mock.calls.find(([, method]) => method === 'PUT');
    expect(write[2].values).toEqual({ ...groupValues, chatEnabled: false });
  });
});

describe.each([['web', WebChat], ['phone', PhoneChat]])('%s disabled chat', (platform, Screen) => {
  it('hides cached messages, prevents composing, and recovers the retained messages when on again', async () => {
    let enabled = true;
    let version = 0;
    const stored = { id: 'message', senderId: 'member', body: 'Retained synthetic hello', createdAt: '2026-12-29T12:00:00Z' };
    const fetch = vi.fn(async () => enabled
      ? Response.json({ items: [stored] })
      : Response.json({ code: 'CHAT_DISABLED' }, { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    const session = { identity: { userId: 'member' }, access: async () => 'synthetic-token' };
    const props = { origin: 'https://groups.example', groupId: 'circle', groupName: 'Synthetic circle',
      session, members: [{ userId: 'member', role: 'owner', displayName: 'Synthetic member' }] };
    const view = await mount(() => createElement(Screen, { ...props, version }));
    expect(view.text()).toContain(stored.body);
    enabled = false;
    version++;
    view.all();
    await settle();
    expect(view.text()).not.toContain(stored.body);
    expect(view.text()).toMatch(/chat.*(?:off|disabled)/i);
    expect(view.text()).not.toContain('Only the sender');
    const composer = view.all().find(item => item.type === (platform === 'web' ? 'textarea' : 'TextInput'));
    expect(!composer || composer.props.disabled === true || composer.props.editable === false).toBe(true);
    enabled = true;
    press(view, 'Try again');
    view.all();
    await settle();
    expect(view.text()).toContain(stored.body);
    expect(fetch.mock.calls.every(([, request]) => request.credentials === 'omit')).toBe(true);
  });
});
