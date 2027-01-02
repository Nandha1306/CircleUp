import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import type { Pool } from 'pg';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;
type Session = Awaited<ReturnType<Providers['nativeLogin']>>;

/** Exercise the actual gateway, publisher, Notifications consumer and rendered web app. */
export async function verifyPaymentReminders(p: Providers, edge: string, notifications: Pool) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? originalFetch(input, init) : p.trustedFetch(input, init);
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const owner = await p.nativeLogin();
    const debtor = await p.nativeLogin();
    const member = await p.nativeLogin();
    const outsider = await p.nativeLogin();
    const ownerId = owner.identity!.userId;
    const debtorId = debtor.identity!.userId;
    const memberId = member.identity!.userId;

    async function circle(name: string) {
      const created = await p.api(owner, edge, '/v1/groups', 'POST', { name });
      assert.equal(created.status, 201);
      const base = '/v1/groups/' + created.body.id;
      for (const person of [debtor, member]) {
        const invite = await p.api(owner, edge, base + '/invites', 'POST', {
          channel: 'email', email: person.identity!.email,
        });
        assert.equal(invite.status, 201);
        const joined = await p.api(person, edge, '/v1/groups/invites/response',
          'POST', { decision: 'accept' }, invite.body.link);
        assert.equal(joined.status, 204);
      }
      const expense = await p.api(owner, edge, base + '/expenses', 'POST', {
        description: 'Reminder acceptance lunch', payerId: ownerId, totalMinor: '1000',
        split: { mode: 'fixed', shares: [{ userId: debtorId, amountMinor: '1000' }] },
      });
      assert.equal(expense.status, 201);
      return { base, groupId: created.body.id as string };
    }

    const apiGroup = await circle('Reminder API ' + randomUUID().slice(0, 8));
    const name = 'Reminder browser ' + randomUUID().slice(0, 8);
    const uiGroup = await circle(name);
    const path = apiGroup.base + '/payment-reminders';
    const before = await p.api(owner, edge, apiGroup.base + '/balances');
    const key = randomUUID();
    const unauthenticated = await p.trustedFetch(edge + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ recipientId: debtorId }),
    });
    assert.equal(unauthenticated.status, 401);
    assert.equal((await p.api(outsider, edge, path, 'POST', { recipientId: debtorId })).status, 403);
    assert.equal((await p.api(owner, edge, path, 'POST', { recipientId: 'bad' })).status, 400);
    assert.equal((await p.api(debtor, edge, path, 'POST', { recipientId: ownerId })).status, 409);
    const sent = await p.api(owner, edge, path, 'POST', { recipientId: debtorId }, undefined, key);
    assert.equal(sent.status, 201);
    assert.deepEqual((await p.api(owner, edge, path, 'POST',
      { recipientId: debtorId }, undefined, key)).body, sent.body);
    assert.equal((await p.api(owner, edge, path, 'POST',
      { recipientId: memberId }, undefined, key)).status, 409);
    const cooldown = await p.api(owner, edge, path, 'POST', { recipientId: debtorId });
    assert.equal(cooldown.status, 429);
    assert.equal(cooldown.body.code, 'PAYMENT_REMINDER_COOLDOWN');
    assert.deepEqual((await p.api(owner, edge, apiGroup.base + '/balances')).body, before.body);

    async function webLogin(session: Session) {
      const context = await browser!.newContext({ viewport: clientViewport(1100, 850) });
      const page = await context.newPage();
      page.setDefaultTimeout(60000);
      await page.goto('http://localhost:5173');
      const email = session.identity!.email;
      await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Request code', exact: true }).click();
      await page.getByText('Code requested.', { exact: false }).waitFor();
      await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
      await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
      return { context, page };
    }

    const creditorWeb = await webLogin(owner);
    const expenseResponses: { status: number; resource: string }[] = [];
    creditorWeb.page.on('response', response => {
      const resource = new URL(response.url()).pathname.split('/').at(-1);
      if (['balances', 'expenses', 'settlements', 'members'].includes(resource ?? '')) {
        expenseResponses.push({ status: response.status(), resource: resource! });
      }
    });
    await creditorWeb.page.getByRole('button', { name: 'My circles', exact: true }).click();
    await creditorWeb.page.getByRole('article').filter({
      has: creditorWeb.page.getByRole('heading', { name, exact: true }),
    }).getByRole('button', { name: 'Open circle', exact: true }).click();
    const remind = creditorWeb.page.getByRole('button', { name: /^Remind/ });
    try {
      await remind.waitFor();
    } catch (error) {
      await captureClientLayout(creditorWeb.page, 'app-us-035', 'missing-remind-diagnostic');
      console.error('Reminder load response statuses:', JSON.stringify(expenseResponses));
      throw error;
    }
    const request = creditorWeb.page.waitForResponse(response =>
      response.url().endsWith(uiGroup.base + '/payment-reminders') &&
      response.request().method() === 'POST');
    await remind.click();
    assert.equal((await request).status(), 201);
    await creditorWeb.page.getByText('Payment reminder sent.', { exact: true }).waitFor();
    await captureClientLayout(creditorWeb.page, 'app-us-035', 'reminder-sent');
    mkdirSync('.tmp/payment-reminders-evidence', { recursive: true });
    await creditorWeb.page.screenshot({ path: '.tmp/payment-reminders-evidence/creditor-sent.png' });

    // Poll only this fixture's inbox rows, leaving the local worker to publish and consume.
    let rows: { user_id: string; group_id: string }[] = [];
    for (let attempt = 0; attempt < 100; attempt++) {
      rows = (await notifications.query<{ user_id: string; group_id: string }>(
        "SELECT user_id,group_id FROM notifications WHERE title='Payment reminder' AND group_id=ANY($1::uuid[])",
        [[apiGroup.groupId, uiGroup.groupId]],
      )).rows;
      if (rows.length === 2) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.user_id === debtorId));
    assert.equal((await notifications.query(
      'SELECT 1 FROM notification_delivery WHERE group_id=ANY($1::uuid[])',
      [[apiGroup.groupId, uiGroup.groupId]],
    )).rowCount, 0);
    const debtorWeb = await webLogin(debtor);
    const inboxLoad = debtorWeb.page.waitForResponse(response => response.url().endsWith('/v1/notifications'));
    await debtorWeb.page.getByRole('button', { name: 'Notifications', exact: true }).click();
    assert.equal((await inboxLoad).status(), 200);
    await debtorWeb.page.getByRole('heading', { name: 'Payment reminder', exact: true }).first().waitFor();
    await captureClientLayout(debtorWeb.page, 'app-us-035', 'recipient-inbox');
    await debtorWeb.page.screenshot({ path: '.tmp/payment-reminders-evidence/debtor-inbox.png' });
    await debtorWeb.context.close();
    await creditorWeb.context.close();
    console.log('APP-US-035 GATEWAY ACCEPTANCE PASS: creditor-only requests, idempotency, 24-hour pair cooldown, unchanged balances, rendered Remind button and recipient-only inbox delivery. Physical phone acceptance pending.');
  } finally {
    globalThis.fetch = originalFetch;
    await browser?.close();
  }
}
