import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

async function eventually(check: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(label);
}

// Real local gateway/providers with synthetic accounts. The optional legacy
// scenario changes only this test's Events row to simulate a pre-deployment poll.
export async function verifyPollClosing(p: Providers, edge: string, service: string, events: Pool) {
  assert.equal((await p.trustedFetch(service + '/readyz')).status, 200);
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? original(input, init) : p.trustedFetch(input, init);
  try {
    const owner = await p.nativeLogin();
    const creator = await p.nativeLogin();
    const voter = await p.nativeLogin();
    const replacement = await p.nativeLogin();
    const group = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Poll closing acceptance' });
    assert.equal(group.status, 201);
    const groupId: string = group.body.id;
    const base = '/v1/groups/' + groupId;
    async function join(session: typeof owner) {
      const invite = await p.api(owner, p.urls.groups, base + '/invites', 'POST',
        { channel: 'email', email: session.identity!.email });
      assert.equal(invite.status, 201);
      assert.equal((await p.api(session, p.urls.groups, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.body.link)).status, 204);
    }
    await join(creator); await join(voter);
    const collection = base + '/polls';
    async function create(milliseconds = 60_000) {
      const response = await p.api(creator, edge, collection, 'POST', {
        question: 'Where?', options: ['Park', 'Cafe'],
        closesAt: new Date(Date.now() + milliseconds).toISOString(),
      });
      assert.equal(response.status, 201, 'Create poll: ' + JSON.stringify(response.body));
      return response.body;
    }
    const path = (id: string) => collection + '/' + id;
    async function vote(session: typeof owner, pollId: string, optionId: string) {
      const response = await p.api(session, edge, path(pollId) + '/vote', 'PUT', { optionId });
      assert.equal(response.status, 200, response.body.code);
    }
    const closedEvents = (id: string) => events.query<{ id: string; payload: { data: { closedBy: string | null } } }>(
      "SELECT id,payload FROM event_event_outbox WHERE payload->>'type'='poll.closed' AND payload->'data'->>'pollId'=$1", [id]);

    const poll = await create();
    const closePath = path(poll.id) + '/close';
    assert.equal((await p.trustedFetch(edge + closePath, { method: 'POST' })).status, 401);
    assert.equal((await p.api(voter, edge, closePath, 'POST')).status, 403);
    assert.equal((await p.api(replacement, edge, closePath, 'POST')).status, 403);
    await vote(owner, poll.id, poll.options[0].id);
    await vote(voter, poll.id, poll.options[0].id);
    await vote(creator, poll.id, poll.options[1].id);
    assert.equal((await p.api(owner, p.urls.groups, base + '/members/' + voter.identity!.userId, 'DELETE')).status, 204);

    const bookmark = (await p.replay.read(groupId)).cursor;
    const closeKey = randomUUID();
    const close = () => p.api(owner, edge, closePath, 'POST', undefined, undefined, closeKey);
    const [first, retry] = await Promise.all([close(), close()]);
    assert.equal(first.status, 200, 'Close while forming: ' + JSON.stringify(first.body));
    assert.deepEqual(retry.body, first.body);
    assert.equal(first.body.state, 'closed');
    assert.ok(first.body.closedAt);
    assert.equal(first.body.result, 'winner');
    assert.equal(first.body.winnerOptionId, poll.options[0].id);
    assert.equal(first.body.totalVotes, 3, 'Votes from the removed member still count');
    const persisted = await closedEvents(poll.id);
    assert.equal(persisted.rowCount, 1);
    assert.equal(persisted.rows[0].payload.data.closedBy, owner.identity!.userId, 'Future inbox delivery must skip the actual manual closer');
    await eventually(async () => (await p.replay.read(groupId, bookmark)).events.some(
      event => event.id === persisted.rows[0].id && event.kind === 'snapshot.changed'),
    'Closure must reach the actual realtime replay feed');

    await join(replacement);
    assert.equal((await p.api(creator, edge, path(poll.id) + '/vote', 'PUT', { optionId: poll.options[0].id })).status, 409);
    const detail = await p.api(creator, edge, path(poll.id));
    assert.equal(detail.body.totalVotes, 3);
    assert.equal(detail.body.winnerOptionId, poll.options[0].id);
    assert.equal((await p.api(owner, edge, closePath, 'POST')).body.closedAt, first.body.closedAt);
    assert.equal((await closedEvents(poll.id)).rowCount, 1, 'New close keys do not duplicate the closure event');

    const tie = await create();
    await vote(owner, tie.id, tie.options[0].id);
    await vote(creator, tie.id, tie.options[1].id);
    const tied = await p.api(creator, edge, path(tie.id) + '/close', 'POST');
    assert.equal(tied.status, 200); assert.equal(tied.body.result, 'tie');
    assert.equal(tied.body.winnerOptionId, null);
    assert.deepEqual(new Set(tied.body.tiedOptionIds), new Set(tie.options.map((option: { id: string }) => option.id)));
    const zero = await create();
    const empty = await p.api(creator, edge, path(zero.id) + '/close', 'POST');
    assert.equal(empty.status, 200); assert.equal(empty.body.result, 'no_votes');
    assert.equal(empty.body.winnerOptionId, null);

    const automatic = await create(4_000);
    await vote(owner, automatic.id, automatic.options[0].id);
    await eventually(async () => (await p.api(creator, edge, path(automatic.id))).body.state === 'closed',
      'The local closure worker must close a due poll');
    const automaticResult = await p.api(creator, edge, path(automatic.id));
    assert.equal(automaticResult.body.result, 'winner');
    assert.equal((await closedEvents(automatic.id)).rows[0].payload.data.closedBy, null);

    const legacy = await create();
    await events.query("UPDATE group_polls SET closes_at=(SELECT cutoff FROM poll_closure_deployment)-interval '1 second' WHERE id=$1", [legacy.id]);
    await eventually(async () => (await p.api(creator, edge, path(legacy.id))).body.state === 'closed',
      'A simulated legacy expired poll must close');
    assert.equal((await closedEvents(legacy.id)).rowCount, 0, 'Legacy closure must be silent');

    assert.equal((await p.api(owner, p.urls.groups, base + '/owner', 'PUT',
      { newOwnerId: replacement.identity!.userId })).status, 200, 'Transfer ownership follows the Groups contract');
    assert.equal((await close()).status, 403, 'A former owner cannot replay an old close receipt');
    console.log('CU-075 LOCAL GATEWAY PASS: authorized close/retry, former-member votes, immutable winner/tie/no-votes, actual realtime refresh, automatic close, silent legacy fixture and permission recheck. Synthetic accounts; inbox delivery still waits for Pavi RPC; no phone/staging acceptance claimed.');
  } finally { globalThis.fetch = original; }
}
