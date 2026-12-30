import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

// Use disposable accounts and a new group so removal never affects the demo circle.
export async function verifyEvents(p: Providers, edge: string, service: string,
  resolver: { currentMembers(groupId: string): Promise<string[]> }) {
  for (const path of ['/healthz', '/readyz']) {
    assert.equal((await p.trustedFetch(service + path)).status, 200);
  }
  const docs = 'http://127.0.0.1:5173/docs';
  for (const path of ['', '/swagger-ui.css', '/swagger-ui-bundle.js']) {
    assert.equal((await fetch(docs + path)).status, 200);
  }
  const contract = await (await fetch(docs + '/openapi.json')).json();
  assert.equal(Object.keys(contract.paths).filter(path => path.startsWith('/groups/{groupId}/events')).length, 5);
  for (const action of ['call', 'announce']) {
    assert.ok(contract.paths['/groups/{groupId}/events/{eventId}/' + action].post);
  }
  const original = globalThis.fetch;
  const originalCurrentMembers = resolver.currentMembers.bind(resolver);
  let syntheticGroupId: string | undefined;
  let failurePhase: 'announcement' | 'reminder' | undefined;
  const failureTimes: Partial<Record<'announcement' | 'reminder', number>> = {};
  let cleanupCall: (() => Promise<{ status: number }>) | undefined;

  // Local LiveKit uses HTTP; only the private HTTPS services need the fixture CA.
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? original(input, init)
    : p.trustedFetch(input, init);
  resolver.currentMembers = async groupId => {
    if (
      process.env.CU059_RETRY === '1' && groupId === syntheticGroupId && failurePhase
    ) {
      const phase = failurePhase;
      failurePhase = undefined;
      failureTimes[phase] = Date.now();
      console.log(`CU-059 injected temporary ${phase} roster failure`);
      throw Error('Temporary test outage');
    }
    return originalCurrentMembers(groupId);
  };
  try {
    const owner = await p.nativeLogin();
    const member = await p.nativeLogin();
    const third = await p.nativeLogin();
    const outsider = await p.nativeLogin();
    const fourth = await p.nativeLogin();
    const group = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Events acceptance' });
    assert.equal(group.status, 201);
    syntheticGroupId = group.body.id;
    const base = '/v1/groups/' + group.body.id;
    const other = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Other circle' });
    assert.equal(other.status, 201);
    const otherBase = '/v1/groups/' + other.body.id;
    for (const [circle, sessions] of [[base, [member, third, fourth]], [otherBase, [member, third]]] as const) {
      for (const session of sessions) {
        const invite = await p.api(owner, p.urls.groups, circle + '/invites', 'POST',
          { channel: 'email', email: session.identity!.email });
        assert.equal(invite.status, 201);
        const joined = await p.api(session, p.urls.groups, '/v1/groups/invites/response',
          'POST', { decision: 'accept' }, invite.body.link);
        assert.equal(joined.status, 204);
      }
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

    const otherEvent = await p.api(owner, edge, otherBase + '/events', 'POST', input);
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
    const announce = item + '/announce';
    const notify = { action: 'notify' };
    const requestKey = randomUUID();
    const send = () => p.api(member, edge, announce, 'POST', notify, undefined, requestKey);
    if (process.env.CU059_RETRY === '1') failurePhase = 'announcement';
    const inboxCount = async (session: typeof owner, kind = 'event.announce_requested') => {
      const result = await p.api(session, edge, '/v1/notifications');
      assert.equal(result.status, 200);
      return result.body.items.filter((n: { groupId: string; kind: string }) =>
        n.groupId === group.body.id && n.kind === kind).length;
    };
    async function waitForCount(session: typeof owner, expected: number, kind = 'event.announce_requested') {
      for (let i = 0; i < 320; i++) {
        if (await inboxCount(session, kind) === expected) return;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      assert.fail('Inbox did not reach expected count ' + expected);
    }
    assert.equal((await p.trustedFetch(edge + announce, { method: 'POST' })).status, 401);
    const expired = await p.trustedFetch(edge + announce, {
      method: 'POST', headers: { Authorization: 'Bearer ' + await p.expiredAccess(member),
        'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(notify),
    });
    assert.equal(expired.status, 401);
    const wrongGroup = otherBase + '/events/' + first.body.id + '/announce';
    assert.equal((await p.api(member, edge, wrongGroup, 'POST', notify)).status, 404);
    assert.equal((await p.api(outsider, edge, announce, 'POST', notify)).status, 403);
    assert.equal((await p.api(owner, edge, path + '/' + randomUUID() + '/announce', 'POST', notify)).status, 404);
    assert.equal((await p.api(owner, edge, announce, 'POST', { ...notify, userId: randomUUID() })).status, 400);
    const mute = await p.api(third, edge, '/v1/notifications/preferences', 'PUT',
      { email: false, push: false, mutedGroupIds: [group.body.id] });
    assert.equal(mute.status, 200);
    for (const result of await Promise.all([send(), send()])) {
      assert.equal(result.status, 202);
      assert.deepEqual(result.body, notify);
    }
    await waitForCount(owner, 1);
    if (process.env.CU059_RETRY === '1') {
      assert.ok(failureTimes.announcement);
      assert.ok(Date.now() >= failureTimes.announcement + 60_000,
        'Announcement roster failure must wait for real Valkey reclaim');
    }
    if (process.env.CU059_RETRY === '1') console.log('CU-059 PASS Valkey pending entry recovered');
    assert.equal(await inboxCount(owner), 1);
    assert.equal(await inboxCount(member), 0);
    assert.equal(await inboxCount(third), 0);
    assert.equal(await inboxCount(outsider), 0);
    assert.equal(await inboxCount(fourth), 1);
    const removed = await p.api(owner, p.urls.groups, base + '/members/' + member.identity!.userId, 'DELETE');
    assert.equal(removed.status, 204);
    for (const result of await Promise.all([create(), answer('maybe'), p.api(member, edge, path), p.api(member, edge, item)])) {
      assert.equal(result.status, 403);
    }
    assert.equal((await send()).status, 403);
    assert.equal((await p.api(owner, edge, announce, 'POST', notify)).status, 202);
    await waitForCount(fourth, 2);
    assert.equal(await inboxCount(owner), 1);
    assert.equal(await inboxCount(member), 0);
    assert.equal(await inboxCount(third), 0);
    assert.equal(await inboxCount(fourth), 2);
    console.log('CU-059 PASS APISIX concurrent notify, four inboxes, mute, removal and retry denial');
    // Disable only the synthetic circle. Check both the writer and the delivery resolver.
    await p.groups.query('UPDATE groups SET is_disabled=true WHERE id=$1', [group.body.id]);
    try {
      assert.equal((await p.api(owner, edge, announce, 'POST', notify)).status, 403);
      assert.equal((await p.api(owner, p.urls.groups, base + '/members')).status, 404);
      assert.deepEqual(await resolver.currentMembers(group.body.id), []);
      assert.equal(await inboxCount(fourth), 2);
      console.log('CU-059 PASS disabled circle denied by Events and Groups roster');
    } finally {
      await p.groups.query('UPDATE groups SET is_disabled=false WHERE id=$1', [group.body.id]);
    }
    const reminder = 'event.reminder_due';
    // Keep both deadlines in the future so this check is independent of overdue policy.
    const startsAt = new Date(Date.now() + 68_000).toISOString();
    const scheduled = await p.api(owner, edge, path, 'POST', {
      ...input, startsAt, reminderMinutes: [1, 0, 1],
    });
    assert.equal(scheduled.status, 201);
    assert.equal(await inboxCount(owner, reminder), 0);
    await waitForCount(owner, 1, reminder);
    assert.ok(Date.now() >= Date.parse(startsAt) - 60_000);
    assert.ok(Date.now() < Date.parse(startsAt));
    assert.equal(await inboxCount(fourth, reminder), 1);
    if (process.env.CU059_RETRY === '1') failurePhase = 'reminder';
    // Start the retry window at the deadline. Valkey reclaims a failed entry after 60 seconds.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(startsAt) - Date.now())));
    await waitForCount(owner, 2, reminder);
    if (process.env.CU059_RETRY === '1') {
      assert.ok(failureTimes.reminder);
      assert.ok(Date.now() >= failureTimes.reminder + 60_000,
        'Reminder roster failure must wait for real Valkey reclaim');
    }
    assert.ok(Date.now() >= Date.parse(startsAt));
    assert.equal(await inboxCount(fourth, reminder), 2);
    assert.equal(await inboxCount(member, reminder), 0);
    assert.equal(await inboxCount(third, reminder), 0);
    console.log('CU-142 PASS APISIX two offsets, duplicate offset, removal and mute');
    if (process.env.CU059_BROWSER === '1') {
      const { chromium } = await import('playwright-core');
      const browser = await chromium.launch({ channel: 'chrome' });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(15000);
        const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
        await page.goto('http://localhost:5173');
        const email = fourth.identity!.email;
        await page.getByLabel('Email', { exact: true }).fill(email);
        const request = () => Promise.all([
          page.waitForResponse(r => r.url().endsWith('/otp/request')), click('Request code'),
        ]);
        let [response] = await request();
        if (response.status() === 429) {
          await page.waitForTimeout((Number(response.headers()['retry-after'] || 60) + 1) * 1000);
          [response] = await request();
        }
        assert.equal(response.status(), 202);
        await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
        await click('Verify and sign in');
        const inboxLoad = page.waitForResponse(response => response.url().endsWith('/v1/notifications'));
        await click('Notifications');
        assert.equal((await inboxLoad).status(), 200);
        await page.getByRole('heading', { name: 'Group event announcement' }).nth(1).waitFor();
        console.log('CU-059 PASS Chrome signed-in recipient saw both announcements');
        await page.getByRole('heading', { name: 'Group event reminder' }).nth(1).waitFor();
        console.log('CU-142 PASS Chrome signed-in recipient saw both reminders');
      } finally { await browser.close(); }
    }

    // The second circle has a separate shared throttle bucket. Reuse its real
    // event and distinct members so each accepted request comes from a sender.
    const otherAnnounce = otherBase + '/events/' + otherEvent.body.id + '/announce';
    const senders = [owner, member, third, owner, member] as const;
    const acceptedKeys: ReturnType<typeof randomUUID>[] = [];
    for (const sender of senders) {
      const requestKey = randomUUID();
      acceptedKeys.push(requestKey);
      const result = await p.api(sender, edge, otherAnnounce, 'POST', notify, undefined, requestKey);
      assert.equal(result.status, 202, 'Five shared announcements should be accepted');
      assert.deepEqual(result.body, notify);
    }
    const sixthKey = randomUUID();
    assert.equal((await p.api(third, edge, otherAnnounce, 'POST', notify, undefined, sixthKey)).status, 429,
      'A sixth sender should hit the circle-wide throttle');
    const replay = await p.api(owner, edge, otherAnnounce, 'POST', notify, undefined, acceptedKeys[0]);
    assert.equal(replay.status, 202, 'A matching accepted key should replay after the throttle is full');
    assert.deepEqual(replay.body, notify);

    // The accepted count in the second circle does not throttle this circle.
    assert.equal((await p.api(owner, edge, announce, 'POST', notify, undefined, randomUUID())).status, 202);
    await waitForCount(fourth, 3);
    assert.equal(await inboxCount(owner), 1);
    assert.equal(await inboxCount(member), 0);
    assert.equal(await inboxCount(third), 0);
    assert.equal(await inboxCount(fourth), 3);
    console.log('CU-059 PASS: event call, retry identity, outsider and cross-group denial, invalid mode, active call; CU-058 event flow');
  } finally {
    try {
      await cleanupCall?.();
    } finally {
      resolver.currentMembers = originalCurrentMembers;
      globalThis.fetch = original;
    }
  }
}
