import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Shell } from '../packages/browser/Shell';

// Rendering the initial page must never expose protected content before sign-in.
it.each([true,false])('gates the initial workspace (admin=%s)', admin => {
  const html = renderToStaticMarkup(createElement(Shell,{admin,pages:{Private:'sensitive data'}}));
  expect(html).toContain('Request email code');
  expect(html).not.toContain('sensitive data');
  expect(html.includes('New member')).toBe(!admin);
});
