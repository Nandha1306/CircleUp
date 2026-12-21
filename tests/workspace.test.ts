import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Workspace, takeInvite } from '../packages/browser/Workspace';

it('consumes only non-empty join fragments', () => {
  const replace = vi.fn();
  for (const path of ['/#section','/join','/other#token']) {
    expect(takeInvite(new URL(path,'https://example.test'),replace)).toBe('');
  }
  expect(takeInvite(new URL('https://example.test/join#invite'),replace)).toBe('invite');
  expect(replace).toHaveBeenCalledTimes(1);
});

it('keeps the map out of inactive pages and opens Groups for invites', () => {
  const pages = {Inbox:'messages',Groups:'map content',Albums:'protected album'};
  const render = (initial:string) => renderToStaticMarkup(createElement(Workspace,{pages,initial}));
  expect(render('unknown')).not.toContain('map content');
  expect(render('Groups')).toContain('map content');
  expect(render('unknown')).not.toContain('protected album');
  expect(render('Albums')).toContain('protected album');
});
