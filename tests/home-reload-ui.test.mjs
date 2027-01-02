import { isValidElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Home } from '../apps/web/RealtimeMemberApp';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, visible: true }));
const api = vi.hoisted(() => vi.fn());

vi.mock('react', async importOriginal => ({
  ...await importOriginal(),
  useContext: () => hooks.visible,
  useState: initial => {
    const held = (hooks.slots[hooks.cursor++] ??= { value: initial });
    return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
  },
  useEffect: (effect, deps) => {
    const held = (hooks.slots[hooks.cursor++] ??= {});
    if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
    held.cleanup?.();
    held.deps = deps;
    held.cleanup = effect();
  },
}));
vi.mock('../packages/browser/api', () => ({
  api,
  feedback: error => error.message,
  bindMemberSession: () => () => {},
}));

beforeEach(() => {
  Object.assign(hooks, { slots: [], cursor: 0, visible: true });
  api.mockReset();
});

const circles = (...names) => ({ items: names.map(name => ({ id: name, name, memberCount: 3 })) });

/** All the text and buttons in the returned elements. */
function read(node, found = { text: '', buttons: [] }) {
  if (Array.isArray(node)) node.forEach(child => read(child, found));
  else if (isValidElement(node)) {
    if (node.type === 'button') found.buttons.push(node.props);
    read(node.props.children, found);
  } else if (typeof node === 'string') found.text += node + ' ';
  return found;
}

/** Render, let the request settle, then render what it changed. */
async function show(visible = true) {
  hooks.visible = visible;
  hooks.cursor = 0;
  Home();
  await new Promise(done => setTimeout(done));
  hooks.cursor = 0;
  return read(Home());
}

it('loads again when the page is shown, and sends nothing while hidden', async () => {
  api.mockResolvedValueOnce(circles('Family')).mockResolvedValueOnce(circles('Family', 'Hikers'));
  expect((await show()).text).toContain('Family');

  await show(false);
  expect(api).toHaveBeenCalledTimes(1);

  expect((await show()).text).toContain('Hikers');
  expect(api).toHaveBeenCalledTimes(2);
});

it('keeps the list when a reload fails', async () => {
  api.mockResolvedValueOnce(circles('Family')).mockRejectedValueOnce(new Error('No connection'));
  await show();
  await show(false);

  const screen = await show();
  expect(api).toHaveBeenCalledTimes(2);
  expect(screen.text).toContain('Family');
  expect(screen.text).not.toContain('No connection');
});

it('shows why the first load failed, and Try again loads the circles', async () => {
  api.mockRejectedValueOnce(new Error('No connection')).mockResolvedValueOnce(circles('Family'));
  const failed = await show();
  expect(failed.text).toContain('No connection');

  failed.buttons[0].onClick();

  const screen = await show();
  expect(screen.text).toContain('Family');
  expect(screen.text).not.toContain('No connection');
});

it('ignores an answer that arrives after a newer request', async () => {
  let answerOld;
  api.mockReturnValueOnce(new Promise(done => { answerOld = done; }))
    .mockResolvedValueOnce(circles('Family', 'Hikers'));
  await show();
  await show(false);
  await show();

  answerOld(circles('Family'));

  expect((await show()).text).toContain('Hikers');
});
