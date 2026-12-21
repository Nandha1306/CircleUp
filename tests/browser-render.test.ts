import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Shell } from '../packages/browser/Shell';
import { Editor } from '../apps/admin/features/policies/Editor';

// Rendering the initial page must never expose protected content before sign-in.
it.each([true,false])('gates the initial workspace (admin=%s)', admin => {
  const html = renderToStaticMarkup(createElement(Shell,{admin,pages:{Private:'sensitive data'}}));
  expect(html).toContain('Request email code');
  expect(html).not.toContain('sensitive data');
  expect(html.includes('New member')).toBe(!admin);
});

it.each(['identity','groups','media','location'] as const)('starts %s with no editable defaults', domain => {
  const html = renderToStaticMarkup(createElement(Editor,{domain}));
  expect(html).toContain('Load policy');
  expect(html).toContain('organization');
  expect(html).not.toContain('Save policy');
});
