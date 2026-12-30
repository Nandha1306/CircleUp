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
import { Groups } from '../packages/groups-ui/Groups';

const me = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
afterEach(() => {
  hooks.slots.forEach(slot => slot.value?.cleanup?.()); hooks.slots = []; hooks.cursor = 0;
  vi.unstubAllGlobals();
});

async function mount(platform, owner = true) {
  let settle;
  let fail = false;
  const mutations = [];
  const send = vi.fn(async (url, options = {}) => {
    if (options.method && options.method !== 'GET') {
      mutations.push({ url, ...options });
      return new Promise(resolve => { settle = () => resolve(fail ? Response.json({}, { status: 503 }) : new Response(null, { status: 204 })); });
    }
    const body = String(url).endsWith('/blocks') ? { items: [] }
      : String(url).endsWith('/members') ? { items: [
        { userId: me, role: owner ? 'owner' : 'member', displayName: 'Synthetic me' },
        { userId: other, role: owner ? 'member' : 'owner', displayName: 'Synthetic other' },
      ] } : { items: [{ id: 'circle', name: 'Synthetic circle', ownerId: owner ? me : other, status: 'active', memberCount: 2 }] };
    return Response.json(body);
  });
  vi.stubGlobal('fetch', send);
  const props = { origin: 'https://synthetic.invalid', Button: platform + 'Button', Field: platform + 'Field', Line: platform + 'Line',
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
