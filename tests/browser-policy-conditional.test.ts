import { afterEach, expect, it, vi } from 'vitest';
import { api, clearSession, setSession } from '../packages/browser/api.js';

afterEach(() => { clearSession(); vi.unstubAllGlobals(); });

it.each(['identity', 'groups', 'location', 'media', 'calls', 'expenses', 'events'])('revalidates scoped %s reads and sends the version on writes', async domain => {
  setSession({ accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 60 });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ version: 'v2' }))
    .mockResolvedValueOnce(Response.json({ version: 'v3' }));
  vi.stubGlobal('fetch', fetcher);
  const cached = { version: 'v1' };
  expect(await api('/admin/policies/' + domain + '?scopeType=global', 'GET', undefined, undefined, {
    etag: '"v1"', cached,
  })).toBe(cached);
  expect(fetcher).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ 'If-None-Match': '"v1"' }),
  }));
  await api('/admin/policies/' + domain, 'PUT', { expectedVersion: 'v1' }, 'test-key');
  expect(fetcher).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ 'If-Match': '"v1"' }),
  }));
  await api('/admin/policies/' + domain + '/rollback', 'POST', { expectedVersion: 'v2' }, 'restore-key');
  expect(fetcher).toHaveBeenNthCalledWith(3, expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ 'If-Match': '"v2"' }),
  }));
});
