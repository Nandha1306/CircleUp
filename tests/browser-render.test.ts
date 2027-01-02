import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Shell } from '../packages/browser/Shell';
import { Editor } from '../apps/admin/features/policies/Editor';

// The whole host module graph is transformed here; parallel suites can exceed 5s.
it('imports the realtime host without reading or consuming the current invitation', async () => {
  vi.stubGlobal('location', {
    get href() { throw new Error('Inactive host read the invitation'); },
  });
  try {
    const { RealtimeMemberApp } = await import('../apps/web/RealtimeMemberApp');
    expect(typeof RealtimeMemberApp).toBe('function');
  } finally {
    vi.unstubAllGlobals();
  }
}, 15000);

// Rendering the initial page must never expose protected content before sign-in.
it.each([true,false])('gates the initial workspace (admin=%s)', admin => {
  const html = renderToStaticMarkup(createElement(Shell,{admin,pages:{Private:'sensitive data'}}));
  expect(html).toContain(admin ? 'Send code' : 'Request email code');
  expect(html).not.toContain('sensitive data');
  expect(html.includes('New member')).toBe(!admin);
});

it.each(['identity','groups','media','location','calls'] as const)('starts %s with no editable defaults', domain => {
  const html = renderToStaticMarkup(createElement(Editor,{domain}));
  expect(html).toContain('Load policy');
  expect(html).toContain('organization');
  expect(html).not.toContain('Save policy');
});
