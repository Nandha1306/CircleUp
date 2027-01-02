import { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0 }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => { const index = hooks.cursor++; return hooks.slots[index] ??= { value: initial }; };
  const memo = (make, deps) => {
    const held = slot({}).value;
    if (!held.deps?.every((value, index) => Object.is(value, deps[index]))) Object.assign(held, { deps, value: make() });
    return held.value;
  };
  const mocked = { ...actual,
    useMemo: memo,
    useCallback: (work, deps) => memo(() => work, deps),
    useState: initial => { const held = slot(initial); return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }]; },
    useRef: initial => slot({ current: initial }).value,
    useEffect: (work, deps) => {
      const held = slot({}).value;
      if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
      held.cleanup?.(); held.deps = deps; held.cleanup = work();
    },
  };
  return { ...mocked, default: mocked };
});
vi.mock('../packages/location-ui/Location', () => ({ Location: () => null }));
const live = vi.hoisted(() => ({ options: undefined }));
vi.mock('../packages/realtime-client/web', () => ({
  createWebClient: options => {
    live.options = options;
    return { subscribe: () => {}, connect: () => {}, close: () => {} };
  },
}));
import { Groups } from '../packages/groups-ui/Groups';

const me = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
afterEach(() => {
  hooks.slots.forEach(slot => slot.value?.cleanup?.()); hooks.slots = []; hooks.cursor = 0;
  vi.unstubAllGlobals();
});

async function mount(platform, owner = true, circle = () => undefined) {
  let settle;
  let fail = false;
  const mutations = [];
  const send = vi.fn(async (url, options = {}) => {
    if (options.method && options.method !== 'GET') {
      mutations.push({ url, ...options });
      return new Promise(resolve => { settle = () => resolve(fail ? Response.json({}, { status: 503 }) : new Response(null, { status: 204 })); });
    }
    const own = String(url).endsWith('/groups/circle') && circle();
    if (own) return own;
    const body = String(url).endsWith('/blocks') ? { items: [] }
      : String(url).endsWith('/members') ? { items: [
        { userId: me, role: owner ? 'owner' : 'member', displayName: 'Synthetic me' },
        { userId: other, role: owner ? 'member' : 'owner', displayName: 'Synthetic other' },
      ] } : { items: [{ id: 'circle', name: 'Synthetic circle', ownerId: owner ? me : other, status: 'active', memberCount: 2 }] };
    return Response.json(body);
  });
  vi.stubGlobal('fetch', send);
  const props = { origin: 'https://synthetic.invalid', Button: platform + 'Button', Field: platform + 'Field', Line: platform + 'Line',
    feed: { platform: 'web', origin: 'https://synthetic.invalid', socketUrl: 'wss://synthetic.invalid' },
    MapView: 'Map', Layout: 'Layout', openGroup: 'circle', session: { identity: { userId: me, sessionId: 'session' }, access: async () => 'synthetic-token' } };
  function draw() {
    hooks.cursor = 0;
    const panel = Groups(props);
    const layout = panel.type(panel.props);
    const nodes = [];
    function visit(node) {
      for (const child of [node].flat(Infinity)) {
        if (!isValidElement(child)) continue;
        nodes.push(child); visit(child.props.children);
      }
    }
    visit(layout.props.members); visit(layout.props.status);
    return { nodes, parts: layout.props, button: label => nodes.find(node => node.props.label === label) };
  }
  draw();
  await vi.waitFor(() => expect(draw().parts.active?.id).toBe('circle'));
  await vi.waitFor(() => expect(draw().parts.busy).toBe(false));
  return { draw, mutations, finish: () => settle(), fail: () => { fail = true; }, recover: () => { fail = false; } };
}

it.each(['web', 'phone'])('%s confirms remove and transfer once, with cancellation and loading states', async platform => {
  const screen = await mount(platform);
  for (const [label, confirm, method, path] of [
    ['Remove Synthetic other', 'Confirm remove member', 'DELETE', '/members/' + other],
    ['Transfer ownership to Synthetic other', 'Confirm transfer ownership', 'PUT', '/owner'],
  ]) {
    const before = screen.mutations.length;
    screen.draw().button(label).props.press();
    screen.draw().button('Cancel membership action').props.press();
    expect(screen.mutations).toHaveLength(before);
    screen.draw().button(label).props.press();
    const pressed = screen.draw().button(confirm).props.press;
    pressed(); pressed();
    await vi.waitFor(() => expect(screen.mutations).toHaveLength(before + 1));
    expect(screen.draw().button(confirm).props.disabled).toBe(true);
    expect(screen.mutations.at(-1)).toMatchObject({ method, url: 'https://synthetic.invalid/v1/groups/circle' + path });
    if (method === 'PUT') expect(JSON.parse(screen.mutations.at(-1).body)).toEqual({ newOwnerId: other });
    screen.finish();
    await vi.waitFor(() => expect(screen.draw().parts.busy).toBe(false));
    expect(screen.draw().button(confirm)).toBeUndefined();
  }
});
it.each(['web', 'phone'])('%s leaves only after confirmation and retains a failed action for retry', async platform => {
  const screen = await mount(platform, false);
  screen.draw().button('Leave group').props.press();
  screen.draw().button('Cancel membership action').props.press();
  expect(screen.mutations).toHaveLength(0);
  screen.draw().button('Leave group').props.press(); screen.fail();
  const pressed = screen.draw().button('Confirm leave circle').props.press;
  pressed(); pressed();
  await vi.waitFor(() => expect(screen.mutations).toHaveLength(1));
  screen.finish();
  await vi.waitFor(() => expect(screen.draw().parts.busy).toBe(false));
  expect(screen.mutations[0]).toMatchObject({ method: 'DELETE', url: 'https://synthetic.invalid/v1/groups/circle/membership' });
  expect(screen.draw().button('Confirm leave circle')).toBeDefined();
  expect(screen.draw().nodes.some(node => node.props.text?.includes('Service unavailable'))).toBe(true);
  screen.recover();
  screen.draw().button('Confirm leave circle').props.press();
  await vi.waitFor(() => expect(screen.mutations).toHaveLength(2));
  screen.finish();
  await vi.waitFor(() => expect(screen.draw().parts.active).toBeUndefined());
});

const ended = 'You can no longer open Synthetic circle. It was deleted, or you are no longer a member.';
const shows = (screen, text) => screen.draw().nodes.some(node => node.props.text === text);

it('keeps the owner in a circle that has too few people left', async () => {
  const forming = { id: 'circle', name: 'Synthetic circle', ownerId: me, status: 'forming', memberCount: 1 };
  const screen = await mount('web', true, () => Response.json(forming));
  live.options.state('denied');
  live.options.clear('circle');
  await vi.waitFor(() => expect(screen.draw().parts.active?.status).toBe('forming'));
  expect(shows(screen, 'Group access changed')).toBe(false);
  expect(shows(screen, ended)).toBe(false);
});

it.each([
  ['the server says the member is gone', async () => Response.json({}, { status: 404 })],
  ['the server cannot be reached', async () => { throw new Error('offline'); }],
])('closes the circle when %s', async (_reason, circle) => {
  const screen = await mount('web', false, circle);
  live.options.clear('circle');
  await vi.waitFor(() => expect(shows(screen, ended)).toBe(true));
  expect(screen.draw().parts.active).toBeUndefined();
});


it('keeps circle deletion behind one explicit confirmation and blocks dismiss while saving', async () => {
  const screen = await mount('web');
  screen.draw().parts.ownerSettings.props.onDeleteRequested();
  screen.draw().parts.dismissMembershipConfirmation();
  expect(screen.mutations).toHaveLength(0);
  screen.draw().parts.ownerSettings.props.onDeleteRequested();
  const confirm = screen.draw().button('Confirm delete circle').props.press;
  confirm(); confirm();
  await vi.waitFor(() => expect(screen.mutations).toHaveLength(1));
  screen.draw().parts.dismissMembershipConfirmation();
  expect(screen.draw().button('Confirm delete circle')).toBeDefined();
  expect(screen.mutations[0]).toMatchObject({ method: 'DELETE', url: 'https://synthetic.invalid/v1/groups/circle' });
  screen.finish();
  await vi.waitFor(() => expect(screen.draw().parts.active).toBeUndefined());
});

it('shows sharing only for an authorized unexpired ordinary-circle snapshot', async () => {
  const screen = await mount('web');
  expect(screen.draw().parts.memberEntries.find(entry => entry.userId === other).sharing).toBeUndefined();
  const current = { id: 'circle', name: 'Synthetic circle', ownerId: me, status: 'active', memberCount: 2 };
  const members = { items: [{ userId: me, role: 'owner' }, { userId: other, role: 'member' }] };
  const share = { id: 'share', userId: other, endsAt: new Date(Date.now() + 3600000).toISOString() };
  live.options.apply('circle', { current, members, locations: { shares: [share], pins: [] } });
  expect(screen.draw().parts.memberEntries.find(entry => entry.userId === other).sharing).toBe(true);
  expect(screen.draw().parts.locationPreview.shares[0].id).toBe('share');
  live.options.apply('circle', { current, members, locations: { shares: [{ ...share, endsAt: '2000-01-01' }], pins: [] } });
  expect(screen.draw().parts.memberEntries.find(entry => entry.userId === other).sharing).toBeFalsy();
  live.options.apply('circle', { current: { ...current, school: true }, members, locations: { shares: [share], pins: [] } });
  expect(screen.draw().parts.memberEntries.some(entry => entry.sharing)).toBe(false);
  expect(screen.draw().parts.locationPreview).toBeUndefined();
});
