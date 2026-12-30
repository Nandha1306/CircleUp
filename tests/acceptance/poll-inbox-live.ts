import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

async function eventually(check: () => Promise<boolean>) {
  const until = Date.now() + 25000;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.fail('Poll notification did not arrive');
}

/** Actual gateway, RPC, publisher, consumer and browser, using synthetic accounts. */
export async function verifyPollInbox(p: Providers, edge: string) {
  const owner = await p.nativeLogin();
  const member = await p.nativeLogin();
  const other = await p.nativeLogin();
  const group = await p.api(owner, edge, '/v1/groups', 'POST', { name: 'Poll inbox acceptance' });
  assert.equal(group.status, 201);
  const base = '/v1/groups/' + group.body.id;
  for (const person of [member, other]) {
    const invite = await p.api(owner, edge, base + '/invites', 'POST', {
      channel: 'email', email: person.identity!.email,
    });
    assert.equal(invite.status, 201);
    assert.equal((await p.api(person, edge, '/v1/groups/invites/response', 'POST',
      { decision: 'accept' }, invite.body.link)).status, 204);
  }
  async function create(question: string, milliseconds = 3600000) {
    const result = await p.api(owner, edge, base + '/polls', 'POST', {
      question, options: ['Park', 'Cafe'], closesAt: new Date(Date.now() + milliseconds).toISOString(),
    });
    assert.equal(result.status, 201);
    return result.body.id as string;
  }
  async function entries(person: typeof owner, pollId: string) {
    const result = await p.api(person, edge, '/v1/notifications');
    assert.equal(result.status, 200);
    return result.body.items.filter((row: { pollId?: string }) => row.pollId === pollId);
  }
  const manual = await create('Open this exact poll');
  const key = randomUUID();
  const close = () => p.api(owner, edge, base + '/polls/' + manual + '/close', 'POST', undefined, undefined, key);
  assert.equal((await close()).status, 200);
  await eventually(async () => (await entries(member, manual)).length === 1 && (await entries(other, manual)).length === 1);
  assert.equal((await entries(owner, manual)).length, 0);
  assert.equal((await close()).status, 200);
  assert.equal((await entries(member, manual)).length, 1);

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: clientViewport(390, 850) });
    page.setDefaultTimeout(60000);
    await page.goto('http://localhost:5173');
    const email = member.identity!.email;
    await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Request code', exact: true }).click();
    await page.getByText('Code requested.', { exact: false }).waitFor();
    await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
    await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
    const inboxLoad = page.waitForResponse(response => response.url().endsWith('/v1/notifications'));
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    assert.equal((await inboxLoad).status(), 200);
    const target = (await entries(member, manual))[0];
    await page.getByRole('article', { name: target.title, exact: true }).first()
      .getByRole('button', { name: 'Open poll', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Circle polls' });
    await panel.getByRole('heading', { name: 'Open this exact poll', exact: true }).waitFor();
    await panel.getByText('No votes', { exact: true }).waitFor();
    await captureClientLayout(page, 'cu-075', 'exact-poll-inbox');
    // Reopening the same notification after returning to the list must work.
    await panel.getByRole('button', { name: 'Back to polls', exact: true }).click();
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await page.getByRole('article', { name: target.title, exact: true }).first()
      .getByRole('button', { name: 'Open poll', exact: true }).click();
    await panel.getByRole('heading', { name: 'Open this exact poll', exact: true }).waitFor();
  } finally { await browser.close(); }

  const forming = await create('Close after membership falls');
  assert.equal((await p.api(owner, edge, base + '/members/' + other.identity!.userId, 'DELETE')).status, 204);
  assert.equal((await p.api(owner, edge, base + '/polls/' + forming + '/close', 'POST')).status, 200);
  await eventually(async () => (await entries(member, forming)).length === 1);
  assert.equal((await entries(owner, forming)).length, 0);
  assert.equal((await entries(other, forming)).length, 0);

  // Verify the remaining member of the forming circle can open the closed result from the inbox.
  const formingBrowser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await formingBrowser.newPage({ viewport: clientViewport(390, 850) });
    page.setDefaultTimeout(60000);
    await page.goto('http://localhost:5173');
    const email = member.identity!.email;
    await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Request code', exact: true }).click();
    await page.getByText('Code requested.', { exact: false }).waitFor();
    await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
    await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
    const inboxLoad = page.waitForResponse(response => response.url().endsWith('/v1/notifications'));
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    assert.equal((await inboxLoad).status(), 200);
    const target = (await entries(member, forming))[0];
    await page.getByRole('article', { name: target.title, exact: true }).first()
      .getByRole('button', { name: 'Open poll', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Circle polls' });
    await panel.getByRole('heading', { name: 'Close after membership falls', exact: true }).waitFor();
    await panel.getByText('No votes', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Back to polls', exact: true }).click();
    assert.equal(await panel.getByRole('button', { name: 'New poll', exact: true }).count(), 0);
    await captureClientLayout(page, 'cu-075', 'forming-poll-readonly');
  } finally { await formingBrowser.close(); }

  // Restore an active circle for the automatic closure case.
  const invite = await p.api(owner, edge, base + '/invites', 'POST', { channel: 'email', email: other.identity!.email });
  assert.equal((await p.api(other, edge, '/v1/groups/invites/response', 'POST', { decision: 'accept' }, invite.body.link)).status, 204);
  const automatic = await create('Automatic close includes everyone', 5000);
  await eventually(async () => (await entries(owner, automatic)).length === 1 && (await entries(member, automatic)).length === 1 && (await entries(other, automatic)).length === 1);
  console.log('CU-075 INBOX GATEWAY PASS: manual closer excluded, exact poll navigation, forming-circle members, departed-member exclusion and automatic recipient fan-out. Synthetic accounts; physical phone/staging acceptance pending.');
}
