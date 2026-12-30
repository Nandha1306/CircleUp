import { afterEach, expect, it, vi } from 'vitest';

// A minimal stand-in for React: state lives in slots and each render reads them again.
const hooks = vi.hoisted(() => ({ slots: [], at: 0, visible: true }));
vi.mock('react', async original => ({
  ...(await original()),
  useState: initial => {
    const slot = (hooks.slots[hooks.at++] ??= { value: initial });
    return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
  },
  useRef: initial => (hooks.slots[hooks.at++] ??= { current: initial }),
  useContext: () => hooks.visible,
  useEffect: (effect, deps) => {
    const slot = (hooks.slots[hooks.at++] ??= {});
    if (slot.deps?.every((value, index) => Object.is(value, deps[index]))) return;
    slot.deps = deps;
    effect();
  },
}));

import { Audit } from '../apps/admin/features/policies/Editor';
import { Organizations } from '../apps/admin/features/organizations/Organizations';
import { Places } from '../apps/admin/features/places/Places';
import { Teachers } from '../apps/admin/features/teachers/Teachers';
import { clearSession, setSession } from '../packages/browser/api';

afterEach(() => {
  Object.assign(hooks, { slots: [], at: 0, visible: true });
  clearSession();
  vi.unstubAllGlobals();
});

it.each([
  ['Teachers', Teachers, ['/admin/teachers']],
  ['Places', Places, ['/admin/places']],
  ['Organizations', Organizations, ['/admin/regions', '/admin/organizations']],
  ['Audit', Audit, ['/admin/audit']],
])('%s loads by itself, once, on the first visit', async (_name, Page, paths) => {
  const requests = [];
  setSession({ accessToken: 'admin-token', tokenType: 'Bearer', expiresIn: 300 });
  vi.stubGlobal('fetch', vi.fn(async url => {
    requests.push(String(url).replace(/^.*\/v1/, ''));
    return Response.json({ items: [] });
  }));

  const draw = async () => {
    hooks.at = 0;
    Page();
    await new Promise(done => setTimeout(done));
  };

  // The workspace mounts every page, so a page nobody opened must not ask the server.
  hooks.visible = false;
  await draw();
  expect(requests).toEqual([]);

  hooks.visible = true;
  await draw();
  await draw();
  expect(requests).toEqual(paths);
});
