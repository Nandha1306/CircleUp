import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { Pool } from 'pg';
import { chromium, type Browser } from 'playwright-core';
import { createEventApi } from '../../packages/events-ui/api';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

// Real local services and gateway with disposable accounts, circles and photos-free events.
export async function verifyPollWinner(p: Providers, edge: string, events: Pool) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? original(input, init) : p.trustedFetch(input, init);
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const owner = await p.nativeLogin();
    const member = await p.nativeLogin();
    const voter = await p.nativeLogin();
    const outsider = await p.nativeLogin();
    const name = 'Winner acceptance ' + randomUUID().slice(0, 8);
    async function circle(label: string) {
      const result = await p.api(owner, edge, '/v1/groups', 'POST', { name: label });
      assert.equal(result.status, 201);
      const base = '/v1/groups/' + result.body.id;
      for (const person of [member, voter]) {
        const invite = await p.api(owner, edge, base + '/invites', 'POST', {
          channel: 'email', email: person.identity!.email,
        });
        assert.equal(invite.status, 201);
        const joined = await p.api(person, edge, '/v1/groups/invites/response',
          'POST', { decision: 'accept' }, invite.body.link);
        assert.equal(joined.status, 204);
      }
      return base;
    }
    const base = await circle(name);
    const other = await circle('Separate winner circle');
    const groupId = base.split('/').at(-1)!;
    const input = {
      title: 'Edited event title', place: 'Edited event place',
      startsAt: '2027-06-15T17:30:00.000Z', timeZone: 'Europe/London',
    };
    async function poll(result: 'open' | 'winner' | 'tie' | 'no_votes', question = 'Choose a place') {
      const created = await p.api(owner, edge, base + '/polls', 'POST', {
        question, options: ['Park', 'Cafe'], closesAt: new Date(Date.now() + 3600000).toISOString(),
      });
      assert.equal(created.status, 201);
      const row = created.body;
      if (result === 'winner' || result === 'tie') {
        assert.equal((await p.api(member, edge, base + '/polls/' + row.id + '/vote',
          'PUT', { optionId: row.options[0].id })).status, 200);
      }
      if (result === 'tie') {
        assert.equal((await p.api(voter, edge, base + '/polls/' + row.id + '/vote',
          'PUT', { optionId: row.options[1].id })).status, 200);
      }
      if (result !== 'open') {
        const closed = await p.api(owner, edge, base + '/polls/' + row.id + '/close', 'POST');
        assert.equal(closed.status, 200);
        assert.equal(closed.body.result, result);
      }
      return row;
    }
    const count = async (id: string) => Number((await events.query<{ count: string }>(
      'SELECT count(*) FROM events WHERE source_poll_id=$1', [id])).rows[0].count);
    for (const kind of ['open', 'tie', 'no_votes'] as const) {
      const invalid = await poll(kind);
      const result = await p.api(member, edge, base + '/events', 'POST', { ...input, sourcePollId: invalid.id });
      assert.equal(result.status, 409);
      assert.equal(result.body.code, 'POLL_WINNER_REQUIRED');
      assert.equal(await count(invalid.id), 0);
    }
    const winner = await poll('winner');
    const linked = { ...input, sourcePollId: winner.id };
    assert.equal((await p.trustedFetch(edge + base + '/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(linked),
    })).status, 401);
    assert.equal((await p.api(outsider, edge, base + '/events', 'POST', linked)).status, 403);
    assert.equal((await p.api(owner, edge, other + '/events', 'POST', linked)).status, 404);
    assert.equal((await p.api(owner, edge, base + '/events', 'POST',
      { ...input, sourcePollId: randomUUID() })).status, 404);
    assert.equal((await p.api(owner, edge, base + '/events', 'POST',
      { ...input, sourcePollId: 'invalid' })).status, 400);
    const key = randomUUID();
    const first = await p.api(member, edge, base + '/events', 'POST', linked, undefined, key);
    assert.equal(first.status, 201);
    assert.equal(first.body.details.sourcePollId, winner.id);
    assert.deepEqual(first.body.details.reminderMinutes, [60]);
    assert.equal(first.body.details.title, input.title);
    const retry = await p.api(member, edge, base + '/events', 'POST', linked, undefined, key);
    assert.equal(retry.status, 201);
    assert.equal(retry.body.id, first.body.id);
    assert.equal((await p.api(member, edge, base + '/events', 'POST',
      { ...linked, title: 'Changed request' }, undefined, key)).status, 409);
    assert.equal((await p.api(owner, edge, base + '/events', 'POST', linked)).body.code, 'POLL_EVENT_EXISTS');
    assert.equal(await count(winner.id), 1);
    const detail = await p.api(owner, edge, base + '/events/' + first.body.id);
    assert.equal(detail.body.details.sourcePollId, winner.id);
    const page = await p.api(member, edge, base + '/events');
    assert.ok(page.body.items.some((event: { id: string }) => event.id === first.body.id));
    const racedPoll = await poll('winner');
    const races = await Promise.all([owner, voter].map(person => p.api(person, edge,
      base + '/events', 'POST', { ...input, sourcePollId: racedPoll.id, reminderMinutes: [] })));
    assert.deepEqual(races.map(result => result.status).sort(), [201, 409]);
    assert.deepEqual(races.find(result => result.status === 201)!.body.details.reminderMinutes, []);
    assert.equal(await count(racedPoll.id), 1);
    const ordinary = await createEventApi({ origin: edge, groupId, session: owner }).create(input, randomUUID());
    assert.deepEqual(ordinary.details.reminderMinutes, []);
    assert.equal(ordinary.details.sourcePollId, undefined);

    // Sign in through the actual web app, then create from a freshly closed winner.
    const uiPoll = await poll('winner', 'Winner gateway picnic');
    const context = await browser.newContext({ viewport: clientViewport(390, 850), locale: 'en-US', timezoneId: 'Asia/Kolkata' });
    const tab = await context.newPage();
    tab.setDefaultTimeout(60000);
    tab.on('pageerror', error => console.log('CU060 browser error:', error.message.slice(0, 220)));
    tab.on('response', response => {
      if (response.status() >= 400 && response.request().resourceType() === 'script') {
        console.log('CU060 script failure:', response.status(), new URL(response.url()).pathname);
      }
    });
    await tab.goto('http://localhost:5173');
    const email = member.identity!.email;
    // Reset only this synthetic fixture challenge, avoiding its signup cooldown.
    await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
    await tab.getByLabel('Email', { exact: true }).fill(email);
    await tab.getByRole('button', { name: 'Request code', exact: true }).click();
    await tab.getByText('Code requested.', { exact: false }).waitFor();
    await tab.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
    await tab.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
    await tab.getByRole('button', { name: 'My circles', exact: true }).click();
    await tab.getByRole('article').filter({ has: tab.getByRole('heading', { name, exact: true }) })
      .getByRole('button', { name: 'Open circle', exact: true }).click();
    const panel = tab.getByRole('region', { name: 'Circle polls' });
    await panel.getByRole('button').filter({ hasText: uiPoll.question }).click();
    const openDraft = () => panel.getByRole('button', { name: 'Create event from winner', exact: true }).click();
    await openDraft();
    assert.equal(await panel.getByLabel('Event title', { exact: true }).inputValue(), uiPoll.question);
    assert.equal(await panel.getByLabel('Place', { exact: true }).inputValue(), 'Park');
    assert.equal(await panel.getByLabel('Event date', { exact: true }).inputValue(), '');
    const deviceZone = await tab.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(await panel.getByLabel('Timezone (IANA)', { exact: true }).inputValue(), deviceZone);
    assert.equal(await panel.getByLabel('Reminder minutes before (blank for none)').inputValue(), '60');
    assert.equal(await count(uiPoll.id), 0);
    await captureClientLayout(tab, 'cu-060', 'winner-draft');
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await count(uiPoll.id), 0);
    await openDraft();
    await panel.getByLabel('Event title', { exact: true }).fill('Edited winner event');
    await panel.getByLabel('Place', { exact: true }).fill('Museum courtyard');
    await panel.getByLabel('Event date', { exact: true }).fill('2027-06-15');
    await panel.getByLabel('Event time', { exact: true }).fill('18:30');
    await panel.getByLabel('Timezone (IANA)', { exact: true }).fill('Europe/London');
    await panel.getByLabel('Reminder minutes before (blank for none)').fill('45');
    mkdirSync('.tmp/cu060-evidence', { recursive: true });
    await panel.screenshot({ path: '.tmp/cu060-evidence/gateway-draft-390.png' });
    const created = tab.waitForResponse(response => response.url().endsWith(base + '/events') &&
      response.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Create event', exact: true }).click({ clickCount: 2 });
    const saved = await created;
    assert.equal(saved.status(), 201);
    const body = await saved.json();
    assert.equal(body.details.sourcePollId, uiPoll.id);
    assert.equal(body.details.startsAt, '2027-06-15T17:30:00.000Z');
    assert.equal(body.details.timeZone, 'Europe/London');
    assert.deepEqual(body.details.reminderMinutes, [45]);
    await panel.getByText('Event created · Edited winner event', { exact: true }).waitFor();
    assert.equal(await count(uiPoll.id), 1);
    await captureClientLayout(tab, 'cu-060', 'winner-saved');
    await panel.screenshot({ path: '.tmp/cu060-evidence/gateway-created-390.png' });
    await panel.getByRole('button', { name: 'Done', exact: true }).click();
    assert.equal(await panel.getByRole('button', { name: 'Create event from winner', exact: true }).count(), 0);
    await context.close();

    assert.equal((await p.api(owner, edge, base + '/members/' + member.identity!.userId, 'DELETE')).status, 204);
    assert.equal((await p.api(member, edge, base + '/events', 'POST', linked, undefined, key)).status, 403);
    console.log('CU-060 LOCAL GATEWAY PASS: winner-only source, current-member access, one-event concurrency/idempotency, defaults, retained source, and real web draft/edit/cancel/create through APISIX. Synthetic accounts; physical-phone/staging acceptance remains pending.');
  } finally {
    await browser?.close();
    globalThis.fetch = original;
  }
}
