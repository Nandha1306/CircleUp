import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

// Synthetic accounts exercise real Identity, Groups, Events and APISIX locally.
// Provider fixtures use local PostgreSQL and certificates; this is not staging.
export async function verifyPolls(p: Providers, edge: string, service: string) {
  assert.equal((await p.trustedFetch(service + '/readyz')).status, 200);
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? original(input, init) : p.trustedFetch(input, init);
  try {
    const owner = await p.nativeLogin();
    const member = await p.nativeLogin();
    const third = await p.nativeLogin();
    const outsider = await p.nativeLogin();
    const group = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Poll acceptance' });
    assert.equal(group.status, 201);
    const base = '/v1/groups/' + group.body.id;
    for (const session of [member, third]) {
      const invite = await p.api(owner, p.urls.groups, base + '/invites', 'POST',
        { channel: 'email', email: session.identity!.email });
      assert.equal(invite.status, 201);
      assert.equal((await p.api(session, p.urls.groups, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.body.link)).status, 204);
    }
    const path = base + '/polls';
    assert.equal((await p.trustedFetch(edge + path)).status, 401);
    assert.equal((await p.api(outsider, edge, path)).status, 403);
    const input = { question: 'Where?', options: ['Park', 'Cafe'],
      closesAt: new Date(Date.now() + 60_000).toISOString() };
    const key = randomUUID();
    const create = () => p.api(member, edge, path, 'POST', input, undefined, key);
    const [first, retry] = await Promise.all([create(), create()]);
    assert.equal(first.status, 201, 'Create poll: ' + JSON.stringify(first.body));
    assert.equal(retry.status, 201);
    assert.deepEqual(first.body, retry.body);
    const item = path + '/' + first.body.id;
    const optionIds = first.body.options.map((option: { id: string }) => option.id);
    const voteKey = randomUUID();
    const cast = () => p.api(member, edge, item + '/vote', 'PUT', { optionId: optionIds[0] }, undefined, voteKey);
    const [vote, repeat] = await Promise.all([cast(), cast()]);
    assert.equal(vote.status, 200); assert.deepEqual(vote.body, repeat.body);
    assert.equal((await p.api(third, edge, item + '/vote', 'PUT', { optionId: optionIds[1] })).status, 200);
    assert.equal((await p.api(member, edge, item + '/vote', 'PUT', { optionId: optionIds[1] })).status, 200);
    const detail = await p.api(member, edge, item);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.totalVotes, 2);
    assert.equal(detail.body.myOptionId, optionIds[1]);
    assert.equal(detail.body.options.reduce((sum: number, option: { votes: number }) => sum + option.votes, 0), 2);
    assert.equal((await cast()).status, 200);
    assert.equal((await p.api(member, edge, item)).body.myOptionId, optionIds[1]);
    assert.equal((await p.api(member, edge, path, 'POST', { ...input, question: 'Changed' }, undefined, key)).status, 409);
    assert.equal((await p.api(owner, edge, path, 'POST', { ...input, options: ['Park', ' PARK '] })).status, 400);
    assert.equal((await p.api(owner, edge, path, 'POST', { ...input, closesAt: '2000-01-01T00:00:00.000Z' })).status, 400);
    assert.equal((await p.api(owner, edge, path + '/' + randomUUID())).status, 404);
    assert.equal((await p.api(owner, edge, path, 'POST', input)).status, 201);
    const page = await p.api(owner, edge, path + '?limit=1');
    assert.equal(page.status, 200); assert.equal(page.body.items.length, 1);
    assert.ok(page.body.nextCursor);
    const next = await p.api(owner, edge, path + '?limit=1&cursor=' + encodeURIComponent(page.body.nextCursor));
    assert.equal(next.status, 200); assert.equal(next.body.items.length, 1);
    assert.notEqual(next.body.items[0].id, page.body.items[0].id);
    assert.equal((await p.api(owner, p.urls.groups, base + '/members/' + member.identity!.userId, 'DELETE')).status, 204);
    for (const response of await Promise.all([create(), cast(), p.api(member, edge, path), p.api(member, edge, item)])) {
      assert.equal(response.status, 403);
    }
    console.log('CU-074 LOCAL GATEWAY PASS: real member sessions, membership, create/vote retries, replacement, counts, pagination, validation and revoked-member denial. Synthetic accounts; not staging or device acceptance.');
  } finally { globalThis.fetch = original; }
}
