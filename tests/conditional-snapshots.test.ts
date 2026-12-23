import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { ConditionalSnapshots } from '../packages/realtime-client/snapshots';
import { installSnapshotValidators, policyMatch } from '../packages/server/policy-http';

it('revalidates JSON only after authorization and changes the validator with the representation', async () => {
  const app = Fastify();
  installSnapshotValidators(app);
  let revision = 1;
  app.get('/v1/groups', async (request, reply) => {
    if (request.headers.authorization !== 'Bearer member') return reply.code(403).send({ code: 'DENIED' });
    return { items: [], revision };
  });
  try {
    const initial = await app.inject({ url: '/v1/groups', headers: { authorization: 'Bearer member' } });
    const etag = initial.headers.etag!;
    const headers = { authorization: 'Bearer member', 'if-none-match': `"other", W/${etag}` };
    const unchanged = await app.inject({ url: '/v1/groups', headers });
    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.body).toBe('');
    expect((await app.inject({ url: '/v1/groups', headers: { 'if-none-match': etag } })).statusCode).toBe(403);
    revision++;
    const changed = await app.inject({ url: '/v1/groups', headers });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
  } finally { await app.close(); }
});

it('reuses 304 bodies, isolates credentials and clears a denied representation', async () => {
  const cache = new ConditionalSnapshots();
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ value: 1 }, { headers: { ETag: '"one"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ value: 2 }, { headers: { ETag: '"two"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ value: 3 }));
  const url = 'https://gateway.test/v1/groups';
  const first = { headers: { Authorization: 'Bearer first' } };
  expect(await cache.json(url, first, transport)).toEqual({ value: 1 });
  expect(await cache.json(url, first, transport)).toEqual({ value: 1 });
  expect(new Headers(transport.mock.calls[1][1]?.headers).get('if-none-match')).toBe('"one"');
  const second = { headers: { Authorization: 'Bearer second' } };
  expect(await cache.json(url, second, transport)).toEqual({ value: 2 });
  expect(new Headers(transport.mock.calls[2][1]?.headers).has('if-none-match')).toBe(false);
  await expect(cache.json(url, second, transport)).rejects.toMatchObject({ status: 403 });
  await cache.json(url, second, transport);
  expect(new Headers(transport.mock.calls[4][1]?.headers).has('if-none-match')).toBe(false);
});

it('does not return a late response after a credential change', async () => {
  const cache = new ConditionalSnapshots();
  let finish!: (response: Response) => void;
  const first = cache.json('/v1/groups', { headers: { Authorization: 'Bearer first' } },
    () => new Promise<Response>(resolve => { finish = resolve; }));
  await cache.json('/v1/groups', { headers: { Authorization: 'Bearer second' } },
    async () => Response.json({ actor: 'second' }));
  finish(Response.json({ actor: 'first' }));
  await expect(first).rejects.toThrow('Obsolete snapshot');
});

it('accepts strong If-Match lists and wildcard but rejects weak and empty preconditions', async () => {
  const app = Fastify();
  app.put('/policy', request => ({ conditional: policyMatch(request, 'v4') }));
  try {
    for (const value of ['"other", "v4"', '*']) {
      expect((await app.inject({ method: 'PUT', url: '/policy', headers: { 'if-match': value } })).statusCode).toBe(200);
    }
    for (const value of ['W/"v4"', '', '"v3"']) {
      expect((await app.inject({ method: 'PUT', url: '/policy', headers: { 'if-match': value } })).statusCode).toBe(412);
    }
  } finally { await app.close(); }
});
