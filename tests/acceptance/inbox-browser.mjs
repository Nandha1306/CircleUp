// Local acceptance only. Seed the launcher's Notifications database, then use the member proxy.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { chromium } from 'playwright-core';
import { createMobileApi } from '../../apps/mobile/features/auth/api.ts';

assert.equal(process.env.NODE_ENV, 'test');
const database = new URL(process.env.CU076_TEST_URL);
assert.equal(database.host, '127.0.0.1:35434');
assert.equal(database.pathname, '/circleup_notifications');
assert.equal(database.search, '');
const pool = new pg.Pool({ connectionString: database.href });
const origin = 'http://localhost:5173';
const dashboard = async path => (await fetch('http://127.0.0.1:5175/api/' + path)).json();
const { accounts } = await dashboard('status');
const browser = await chromium.launch({ channel: 'chrome' });
const ids = Array.from({ length: 26 }, () => randomUUID());
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function signIn(index) {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(origin);
  const { email } = accounts[index];
  await page.getByLabel('Email', { exact: true }).fill(email);
  for (let attempt = 0; attempt < 2; attempt++) {
    const [sent] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/otp/request')),
      button(page, 'Request code').click(),
    ]);
    if (sent.status() === 202) break;
    assert.equal(sent.status(), 429);
    await page.waitForTimeout((Number(sent.headers()['retry-after'] || 60) + 1) * 1000);
  }
  const mail = await dashboard('mailbox?email=' + encodeURIComponent(email));
  await page.getByLabel('Verification code').fill(mail.at(-1).code);
  await button(page, 'Verify and sign in').click();
  await button(page, 'Notifications').waitFor();
  return page;
}

async function load(page, refresh = false) {
  if (!refresh) await button(page, 'Notifications').click();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/v1/notifications')),
    button(page, refresh ? 'Refresh inbox' : 'Load inbox').click(),
  ]);
  assert.equal(response.status(), 200);
  const token = (await response.request().headerValue('authorization')).slice(7);
  return { token, ...await response.json() };
}

try {
  assert.equal((await fetch(origin + '/v1/notifications')).status, 401);
  const first = await signIn(1);
  const second = await signIn(2);
  const owner = await load(first);
  const other = await load(second);
  const seed = owner.items.find(item => item.kind === 'local.demo');
  assert.ok(seed);
  const inserted = await pool.query(`
    INSERT INTO notifications(id,user_id,kind,title,group_id)
    SELECT fixture.id,n.user_id,'local.demo.inbox','Inbox sample ' || fixture.position,n.group_id
    FROM notifications n CROSS JOIN unnest($1::uuid[]) WITH ORDINALITY AS fixture(id,position)
    WHERE n.id=$2 AND n.kind='local.demo'`, [ids, seed.id]);
  assert.equal(inserted.rowCount, 26);
  const mobile = createMobileApi(origin + '/v1');
  const pageOne = await load(first, true);
  assert.equal(pageOne.items.length, 25);
  assert.ok(pageOne.nextCursor);
  await first.getByText('25 unread on loaded pages', { exact: true }).waitFor();
  const target = pageOne.items[0];
  assert.ok(ids.includes(target.id));
  await assert.rejects(mobile.markRead(other.token, target.id), { status: 404 });
  assert.ok(!(await load(second, true)).items.some(item => ids.includes(item.id)));
  const next = await mobile.notices(owner.token, pageOne.nextCursor);
  assert.ok(next.items.some(item => ids.includes(item.id)));
  assert.ok(next.items.every(item => !pageOne.items.some(row => row.id === item.id)));
  const card = first.getByRole('article', { name: target.title, exact: true });
  await card.getByRole('button', { name: 'Mark read' }).click();
  await first.getByText('24 unread on loaded pages', { exact: true }).waitFor();
  await mobile.markRead(owner.token, target.id);
  assert.equal((await mobile.notices(owner.token)).items.find(row => row.id === target.id)?.read, true);
  await button(first, 'Unread only').click();
  await card.waitFor({ state: 'hidden' });
  await button(first, 'Read only').click();
  await card.waitFor();
  await button(first, 'All').click();
  await button(first, 'More').click();
  await first.getByText((25 + next.items.length) + ' loaded', { exact: true }).waitFor();
  for (const width of [320, 390, 768, 1360]) {
    await first.setViewportSize({ width, height: 840 });
    assert.ok(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow ' + width);
  }
  await card.getByText('Open my circles').click();
  await first.locator('section[aria-label=Groups]').waitFor();
  await first.reload();
  const saved = await load(first);
  assert.equal(saved.items.find(item => item.id === target.id)?.read, true);
  await button(first, 'Sign out').click();
  await button(first, 'Request code').waitFor();
  const again = await signIn(1);
  assert.equal((await load(again)).items.find(item => item.id === target.id)?.read, true);
  console.log('CU-076 PASS two accounts, isolation, cursor, filters, count, widths, navigation, reload and login');

  // Only these states use intercepted responses. Never intercept the real persistence checks.
  let scenario = 'offline';
  await again.route('**/v1/notifications*', async route => {
    if (scenario === 'offline') {
      await again.getByText('Updating inbox...', { exact: true }).waitFor();
      assert.ok(await button(again, 'Refresh inbox').isDisabled());
      return route.abort();
    }
    if (scenario === 'empty') return route.fulfill({ json: { items: [] } });
    const more = new URL(route.request().url()).searchParams.has('cursor');
    const announcement = { ...target, kind: 'event.announce_requested', title: 'Group event announcement' };
    const reminder = { ...pageOne.items[1], kind: 'event.reminder_due', title: 'Group event reminder' };
    return route.fulfill({ json: more
      ? { items: [announcement, reminder] }
      : { items: [{ ...announcement, read: true }], nextCursor: 'overlap' } });
  });
  const refresh = () => button(again, 'Refresh inbox').click();
  await refresh();
  await again.getByText(/Cannot reach the service/).waitFor();
  scenario = 'empty';
  await refresh();
  await again.getByText('No notifications yet.').waitFor();
  scenario = 'overlap';
  await refresh();
  await button(again, 'More').click();
  await again.getByText('1 unread', { exact: true }).waitFor();
  for (const title of ['Group event announcement', 'Group event reminder']) {
    assert.equal(await again.getByRole('article', { name: title, exact: true }).count(), 1);
  }
  console.log('CU-076 PASS simulated loading, offline, empty, overlapping announcement and reminder');
} finally {
  await browser.close();
  await pool.query("DELETE FROM notifications WHERE id=ANY($1::uuid[]) AND kind='local.demo.inbox'", [ids]);
  await pool.end();
}
