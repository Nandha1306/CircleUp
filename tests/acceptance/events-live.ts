import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

// Use disposable accounts and a new group so removal never affects the demo circle.
export async function verifyEvents(p: Providers, edge: string, service: string) {
  for (const path of ['/healthz', '/readyz']) {
    assert.equal((await p.trustedFetch(service + path)).status, 200);
  }
  const docs = 'http://127.0.0.1:5173/docs';
  for (const path of ['', '/swagger-ui.css', '/swagger-ui-bundle.js']) {
    assert.equal((await fetch(docs + path)).status, 200);
  }
  const contract = await (await fetch(docs + '/openapi.json')).json();
  assert.equal(Object.keys(contract.paths).filter(path => path.startsWith('/groups/{groupId}/events')).length, 4);
  const original = globalThis.fetch;
  let cleanupCall: (() => Promise<{ status: number }>) | undefined;

  // Local LiveKit uses HTTP; only the private HTTPS services need the fixture CA.
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? original(input, init)
    : p.trustedFetch(input, init);
  try {
    const owner = await p.nativeLogin();
    const member = await p.nativeLogin();
    const third = await p.nativeLogin();
    const outsider = await p.nativeLogin();
    const group = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Events acceptance' });
    assert.equal(group.status, 201);
    const base = '/v1/groups/' + group.body.id;
    for (const session of [member, third]) {
      const invite = await p.api(owner, p.urls.groups, base + '/invites', 'POST',
        { channel: 'email', email: session.identity!.email });
      assert.equal(invite.status, 201);
      const joined = await p.api(session, p.urls.groups, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.body.link);
      assert.equal(joined.status, 204);
    }
    const path = base + '/events';
    assert.equal((await p.api(owner, edge, '/v1/groups/' + randomUUID() + '/events')).status, 404);
    assert.equal((await p.trustedFetch(edge + path)).status, 401);
    assert.equal((await p.trustedFetch(edge + path, { headers: { authorization: 'Bearer invalid' } })).status, 401);
    const input = { title: 'Picnic', place: 'Park', startsAt: '2027-01-16T12:00:00+05:30',
      timeZone: 'Asia/Kolkata', reminderMinutes: [15] };
    const key = randomUUID();
    const create = () => p.api(member, edge, path, 'POST', input, undefined, key);
    const [first, retry] = await Promise.all([create(), create()]);
    assert.equal(first.status, 201, 'Create event: ' + JSON.stringify(first.body));
    assert.equal(retry.status, 201, 'Retry event creation: ' + JSON.stringify(retry.body));
    assert.equal(first.body.id, retry.body.id);
    assert.equal(first.body.organizerId, member.identity!.userId);
    assert.equal(first.body.details.startsAt, '2027-01-16T06:30:00.000Z');
    assert.equal(first.body.details.timeZone, input.timeZone);
    assert.deepEqual(first.body.details.reminderMinutes, [15]);
    const callPath = path + '/' + first.body.id + '/call';
    const callKey = randomUUID();
    const startCall = () => p.api(member, edge, callPath, 'POST', { mode: 'audio' }, undefined, callKey);
    const startedCall = await startCall();
    const retriedCall = await startCall();
    assert.equal(startedCall.status, 201, 'Start event call: ' + JSON.stringify(startedCall.body));
    const activeCallId = startedCall.body.callId;

    cleanupCall = () => p.api(member, edge,
      `/v1/groups/${group.body.id}/calls/${activeCallId}`, 'DELETE');
    assert.equal(retriedCall.status, 201, 'Retry event call: ' + JSON.stringify(retriedCall.body));
    assert.equal(retriedCall.body.callId, startedCall.body.callId);
    assert.equal((await p.api(outsider, edge, callPath, 'POST', { mode: 'audio' })).status, 403);
    assert.equal((await p.api(member, edge, callPath, 'POST', { mode: 'screen' })).status, 400);
    const missingKey = await fetch(edge + callPath, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await member.access(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'audio' }),
    });
    assert.equal(missingKey.status, 400);
    const active = await p.api(member, edge, `/v1/groups/${group.body.id}/calls/active`);
    assert.equal(active.status, 200);
    assert.equal(active.body.id, startedCall.body.callId);

    const otherGroup = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Another events group' });
    assert.equal(otherGroup.status, 201);
    for (const session of [member, third]) {
      const invite = await p.api(owner, p.urls.groups, `/v1/groups/${otherGroup.body.id}/invites`, 'POST',
        { channel: 'email', email: session.identity!.email });
      assert.equal(invite.status, 201);
      assert.equal((await p.api(session, p.urls.groups, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.body.link)).status, 204);
    }
    const otherEvent = await p.api(owner, edge, `/v1/groups/${otherGroup.body.id}/events`, 'POST', input);
    assert.equal(otherEvent.status, 201);
    assert.equal((await p.api(owner, edge, `${base}/events/${otherEvent.body.id}/call`,
      'POST', { mode: 'audio' })).status, 404);
    assert.equal((await cleanupCall()).status, 204);
    cleanupCall = undefined;
    const later = { ...input, startsAt: '2027-01-17T12:00:00Z' };
    assert.equal((await p.api(member, edge, path, 'POST', later, undefined, key)).status, 409);
    assert.equal((await p.api(owner, edge, path, 'POST', later)).status, 201);
    for (const changes of [{ title: '' }, { timeZone: 'Invalid/Zone' }, { organizerId: randomUUID() },
      { title: 'Bad\0title' }, { place: 'Bad\0place' },
      { startsAt: '0000-01-01T00:00:00Z' }, { startsAt: '9999-12-31T23:59:59-01:00' },
      { reminderMinutes: [-1] }, { startsAt: '2027-02-30T00:00:00Z' }]) {
      assert.equal((await p.api(owner, edge, path, 'POST', { ...input, ...changes })).status, 400);
    }
    assert.equal((await p.api(owner, edge, path + '?limit=101')).status, 400);
    assert.equal((await p.api(owner, edge, path + '?cursor=bad')).status, 400);
    const page = await p.api(owner, edge, path + '?limit=1');
    assert.equal(page.body.items[0].id, first.body.id);
    const next = await p.api(owner, edge, path + '?limit=1&cursor=' + encodeURIComponent(page.body.nextCursor));
    assert.equal(next.body.items.length, 1);
    assert.equal(next.body.nextCursor, undefined);
    assert.notEqual(next.body.items[0].id, first.body.id);
    const item = path + '/' + first.body.id;
    const answer = (choice: string) => p.api(member, edge, item + '/rsvp', 'PUT', { choice });
    assert.equal((await answer('unknown')).status, 400);
    assert.deepEqual((await answer('yes')).body.rsvpCounts, { yes: 1, no: 0, maybe: 0 });
    assert.deepEqual((await answer('maybe')).body.rsvpCounts, { yes: 0, no: 0, maybe: 1 });
    const updates = await Promise.all([answer('yes'), answer('no')]);
    assert.ok(updates.every(result => result.status === 200));
    const detail = await p.api(owner, edge, item);
    assert.equal(detail.status, 200);
    const counts = detail.body.rsvpCounts;
    assert.equal(counts.yes + counts.no, 1);
    assert.equal(counts.maybe, 0);
    assert.equal((await p.api(owner, edge, path + '/' + randomUUID())).status, 404);
    const removed = await p.api(owner, p.urls.groups, base + '/members/' + member.identity!.userId, 'DELETE');
    assert.equal(removed.status, 204);
    for (const result of await Promise.all([create(), answer('maybe'), p.api(member, edge, path), p.api(member, edge, item)])) {
      assert.equal(result.status, 403);
    }
    console.log('CU-059 PASS: event call, retry identity, outsider and cross-group denial, invalid mode, active call; CU-058 event flow');
  } finally {
    try {
      await cleanupCall?.();
    } finally {
      globalThis.fetch = original;
    }
  }
}
