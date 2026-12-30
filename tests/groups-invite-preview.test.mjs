import { isValidElement } from 'react';
import { expect, it, vi } from 'vitest';

// No renderer is needed: hooks run in a tiny runtime and the join panel is read directly.
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0 }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => hooks.slots[hooks.cursor++] ??= { value: initial };
  const mocked = { ...actual,
    useMemo: make => make(),
    useCallback: work => work,
    useState: initial => {
      const held = slot(initial);

      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot({ current: initial }).value,
    useEffect: () => {},
  };

  return { ...mocked, default: mocked };
});
vi.mock('../packages/location-ui/Location', () => ({ Location: () => null }));

import { Groups } from '../packages/groups-ui/Groups';

it('answers a preview beside its button and forgets it with the link', async () => {
  let status = 200;
  vi.stubGlobal('fetch', vi.fn(async url => String(url).endsWith('/join-link/join')
    ? Response.json({ status: 'waiting' })
    : String(url).endsWith('/v1/groups')
      ? Response.json({ items: [] })
      : Response.json({ groupName: 'Synthetic circle' }, { status })));
  const props = { origin: 'https://synthetic.invalid', Button: 'Button', Field: 'Field', Line: 'Line',
    MapView: 'Map', Layout: 'Layout', session: { identity: { userId: 'me', sessionId: 'session' }, access: async () => 'synthetic-token' } };

  function draw() {
    hooks.cursor = 0;
    const panel = Groups(props);
    const parts = panel.type(panel.props).props;
    const nodes = node => [node].flat(Infinity).filter(isValidElement)
      .flatMap(child => [child, ...nodes(child.props.children)]);
    const join = nodes(parts.join);

    return {
      busy: parts.busy,
      top: nodes(parts.status).map(node => node.props.text),
      below: join.filter(node => node.type === 'Line').map(node => node.props.text),
      find: label => join.find(node => node.props.label === label),
    };
  }
  const type = value => draw().find('Invitation link or token').props.change(value);
  async function press(label) {
    draw().find(label).props.press();
    await vi.waitFor(() => expect(draw().busy).toBe(false));
  }

  type('https://synthetic.invalid/#g_first');
  await press('Preview circle link');
  expect(draw().below).toEqual(['Synthetic circle']);
  expect(draw().top).not.toContain('Synthetic circle');

  type('https://synthetic.invalid/#g_second');
  expect(draw().below).toEqual(['']);

  status = 404;
  await press('Preview circle link');
  expect(draw().below).toEqual(['Group or invite unavailable.']);

  status = 200;
  await press('Preview circle link');
  await press('Join circle');
  type('https://synthetic.invalid/#g_second');
  expect(draw().below).toEqual(['']);

  // Each device words a lost connection in its own technical way, so members get one plain sentence.
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('fetch failed: java.net.ConnectException');
  });
  await press('Preview circle link');
  expect(draw().below).toEqual(['Cannot connect. Check your connection and try again.']);

  vi.unstubAllGlobals();
});
