import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, type Browser } from 'playwright-core';

const origin = 'http://localhost:5173';

// Use independent browser storage. Codes stay inside the local test process.
async function login(browser: Browser, name: 'nandha' | 'pavi') {
  const page = await browser.newPage();
  const email = name + '.demo@example.test';
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(email);
  async function requestCode() {
    const sent = page.waitForResponse(r => r.url().endsWith('/auth/otp/request'));
    await page.getByRole('button', { name: 'Request code' }).click();
    return sent;
  }
  let response = await requestCode();
  if (response.status() === 429) {
    await page.waitForTimeout(1000 * (Number(response.headers()['retry-after'] || 60) + 1));
    response = await requestCode();
  }
  assert.equal(response.status(), 202);
  const mail = await fetch('http://127.0.0.1:5175/api/mailbox?email=' + encodeURIComponent(email));
  const entries = await mail.json() as { code: string }[];
  await page.getByLabel('Verification code').fill(entries.at(-1)!.code);
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await page.getByRole('button', { name: 'My circles', exact: true }).waitFor();
  return page;
}

async function main() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.CU059_UI, '1');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const sender = await login(browser, 'nandha');
    const recipient = await login(browser, 'pavi');
    const senderInbox = sender.getByRole('article', { name: 'Group event announcement' });
    const readSenderCount = async () => {
      const loaded = sender.waitForResponse(r => r.url().includes('/v1/notifications') && r.request().method() === 'GET');
      await sender.getByRole('button', { name: 'Notifications', exact: true }).click();
      const response = await loaded;
      assert.equal(response.status(), 200);
      const result = await response.json() as { items: { kind: string }[] };
      await sender.locator('[aria-busy="false"]').getByRole('button', { name: 'Refresh inbox' }).waitFor();
      assert.equal(await senderInbox.count(), result.items.filter(item => item.kind === 'event.announce_requested').length);
      return senderInbox.count();
    };
    const senderBefore = await readSenderCount();
    const recipientLoad = recipient.waitForResponse(r => r.url().includes('/v1/notifications') && r.request().method() === 'GET');
    await recipient.getByRole('button', { name: 'Notifications', exact: true }).click();
    assert.equal((await recipientLoad).status(), 200);
    const inbox = recipient.getByRole('article', { name: 'Group event announcement' });
    const refresh = recipient.getByRole('button', { name: 'Refresh inbox' });
    await refresh.waitFor();
    const before = await inbox.count();
    await sender.getByRole('button', { name: 'My circles', exact: true }).click();
    await sender.getByRole('article').filter({ hasText: 'CircleUp demo' })
      .getByRole('button', { name: 'Open circle' }).click();
    const panel = sender.getByRole('region', { name: 'Circle events' });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    await button('New event').click();
    const title = 'Announcement ' + randomUUID();
    await panel.getByLabel('Event title').fill(title);
    await panel.getByLabel('Place', { exact: true }).fill('Park');
    await panel.getByLabel('Date', { exact: true }).fill('2027-01-16');
    await panel.getByLabel('Start time').fill('12:30');
    await button('Create event').click();
    await panel.getByRole('heading', { name: title }).waitFor();

    const keys: string[] = [];
    const pattern = '**/events/*/announce';
    await sender.route(pattern, async route => {
      const request = route.request();
      assert.equal(request.method(), 'POST');
      assert.deepEqual(request.postDataJSON(), { action: 'notify' });
      keys.push(request.headers()['idempotency-key']);
      const response = await route.fetch();
      assert.equal(response.status(), keys.length === 7 ? 429 : 202);
      if (keys.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
    await button('Notify everyone').click();
    await button('Cancel notification').click();
    assert.equal(keys.length, 0);
    await button('Notify everyone').click();
    await button('Send notification').evaluate(node => {
      (node as HTMLButtonElement).click();
      (node as HTMLButtonElement).click();
    });
    await button('Try again').click();
    const success = panel.getByText('Members notified. Your request is queued. Delivery is not confirmed.', { exact: true });
    await success.waitFor();
    assert.ok(keys[0]?.length >= 16);
    assert.deepEqual(keys, [keys[0], keys[0]]);
    console.log('PASS cancel, duplicate clicks and same-key retry after lost APISIX 202');

    for (let attempt = 0; attempt < 15; attempt++) {
      const loaded = recipient.waitForResponse(r => r.url().includes('/v1/notifications') && r.request().method() === 'GET');
      await refresh.click();
      assert.equal((await loaded).status(), 200);
      if (await inbox.nth(before).isVisible()) break;
      await recipient.waitForTimeout(500);
    }
    await inbox.nth(before).waitFor();
    assert.equal(await inbox.count(), before + 1);
    console.log('PASS recipient saw exactly one new announcement in the real inbox');
    // The dropped response and replay used one slot. Four more must fit.
    for (let i = 0; i < 4; i++) {
      await button('Notify everyone').click();
      const accepted = sender.waitForResponse(pattern);
      await button('Send notification').click();
      assert.equal((await accepted).status(), 202);
      await success.waitFor();
    }
    await button('Notify everyone').click();
    await button('Send notification').click();
    await panel.getByRole('alert').filter({ hasText: /please wait/i }).waitFor();
    assert.equal(new Set(keys).size, 6);
    assert.equal(await readSenderCount(), senderBefore);
    console.log('PASS real sixth request returned 429, sender saw acknowledgement and no inbox copy');
  } finally {
    await browser.close();
  }
}

void main().catch(error => {
  const location = error.stack?.split('\n').find((line: string) => line.includes('event-notify-ui.ts:'));
  console.error('CU-059 failed', error.name, location);
  process.exitCode = 1;
});
