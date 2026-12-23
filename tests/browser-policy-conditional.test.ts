import { afterEach, expect, it, vi } from 'vitest';
import { api, clearSession, setSession } from '../packages/browser/api.js';

afterEach(() => { clearSession(); vi.unstubAllGlobals(); });

it('reuses a scoped cached response on 304 and sends the version on writes', async () => {
  setSession({ accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 60 });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ version: 'v2' }));
  vi.stubGlobal('fetch', fetcher);
  const cached = { version: 'v1' };
  expect(await api('/admin/policies/identity?scopeType=global', 'GET', undefined, undefined, {
    etag: '"v1"', cached,
  })).toBe(cached);
  expect(fetcher).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ 'If-None-Match': '"v1"' }),
  }));
  await api('/admin/policies/identity', 'PUT', { expectedVersion: 'v1' }, 'test-key');
  expect(fetcher).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
    headers: expect.objectContaining({ 'If-Match': '"v1"' }),
  }));
});
