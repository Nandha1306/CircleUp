import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

// Real Money components with synthetic service responses only.
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const directory = '.tmp/redesign-evidence';
mkdirSync(directory, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  async function checkPhonePanel(panel, name) {
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds = await panel.boundingBox();
    assert.ok(bounds && bounds.width > 0 && bounds.x >= 0 && bounds.x + bounds.width <= 391);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await panel.evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
    await page.screenshot({ path: directory + '/' + name + '-narrow.png', fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  const expense = { id: 'expense-fixture', actorId: 'fixture-user', description: 'Fixture lunch', payerId: 'fixture-user', totalMinor: '1200', currency: 'INR', shares: [{ userId: 'fixture-user', amountMinor: '600' }, { userId: 'peer', amountMinor: '600' }], split: { mode: 'equal', userIds: ['fixture-user', 'peer'] }, createdAt: new Date().toISOString() };
  const writes = [];
  let scenario = 'initial';
  let failSettle = true;
  let failConfirm = true;
  let settlements = [];
  const parentAttempts = [];
  let parentIntercepted;
  let releaseParent;
  const parentHeld = new Promise(resolve => { parentIntercepted = resolve; });
  const parentResume = new Promise(resolve => { releaseParent = resolve; });
  await page.route('**/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path.endsWith('/balances')) {
      const owes = scenario === 'debt' || scenario === 'parent';
      return json({ currency: 'INR', balances: [{ userId: 'fixture-user', netMinor: owes ? '-600' : '600' }, { userId: 'peer', netMinor: owes ? '600' : '-600' }], suggestedPayments: [{ fromUserId: owes ? 'fixture-user' : 'peer', toUserId: owes ? 'peer' : 'fixture-user', amountMinor: '600' }] });
    }
    if (path.endsWith('/expenses')) return json({ items: [expense] });
    if (path.endsWith('/settlements') && request.method() === 'POST') {
      if (failSettle) { failSettle = false; return json({}, 503); }
      writes.push({ method: 'settle' });
      return json({}, 201);
    }
    if (path.endsWith('/confirm') && request.method() === 'POST') {
      if (failConfirm) { failConfirm = false; return json({}, 503); }
      writes.push({ method: 'confirm' });
      settlements = [];
      return json({});
    }
    if (path.endsWith('/settlements')) return json({ items: settlements });
    if (path.endsWith('/parent-payment-context')) return json({ parents: scenario === 'parent' ? [{ id: 'parent-1', displayName: 'Parent Alpha' }] : [], currency: 'INR' });
    if (path.endsWith('/parent-payment-requests') && request.method() === 'POST') {
      parentAttempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      if (parentAttempts.length === 1) return json({}, 503);
      parentIntercepted();
      await parentResume;
      writes.push({ method: 'parent' });
      return json({ id: 'parent-request' }, 201);
    }
    if (path.endsWith('/parent-payment-requests')) return json({ items: [] });
    if (path.endsWith('/teacher-splits/context')) return json({}, 403);
    if (path.endsWith('/expenses/expense-fixture') && request.method() === 'PUT') {
      writes.push({ method: request.method(), body: request.postDataJSON() });
      Object.assign(expense, request.postDataJSON());
      return json(expense);
    }
    if (path.endsWith('/expenses/expense-fixture') && request.method() === 'DELETE') {
      writes.push({ method: request.method() });
      expense.deletedAt = new Date().toISOString();
      return json(expense);
    }
    return json({}, 404);
  });
  await page.goto((process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190') + '/tests/fixtures/redesign-screen.html?money');
  const view = page.getByRole('button', { name: 'View · Fixture lunch', exact: true });
  await view.click();
  await page.getByRole('dialog', { name: 'Expense details', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await view.waitFor();
  assert.equal(await view.evaluate(element => element === document.activeElement), true, 'Escape restores the expense opener');
  await view.click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('dialog', { name: 'Edit expense', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete expense', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Keep it', exact: true }).click();
  assert.equal(writes.length, 0);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('This expense was deleted', { exact: true }).waitFor();
  assert.equal(writes.filter(item => item.method === 'DELETE').length, 1);
  await page.getByRole('button', { name: 'Close expense', exact: true }).click();
  scenario = 'debt';
  await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
  await page.getByRole('button', { name: /^Mark settled · / }).click();
  const settle = page.getByRole('dialog', { name: 'Confirm settlement' });
  await checkPhonePanel(settle, 'money-settlement');
  await settle.getByRole('button', { name: 'Yes, mark settled' }).click();
  await settle.getByText(/couldn't mark it settled/i).waitFor();
  await settle.getByRole('button', { name: 'Yes, mark settled' }).click();
  await settle.waitFor({ state: 'detached' });
  assert.equal(writes.filter(item => item.method === 'settle').length, 1);
  scenario = 'receipt';
  settlements = [{ id: 'payment', fromUserId: 'peer', toUserId: 'fixture-user', amountMinor: '600', status: 'pending' }];
  await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
  await page.getByRole('button', { name: 'Review payment', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review payment' });
  await checkPhonePanel(review, 'money-receipt-review');
  await review.getByRole('button', { name: 'Yes, I got it' }).click();
  await review.getByText(/couldn't save your answer/i).waitFor();
  await review.getByRole('button', { name: 'Yes, I got it' }).click();
  await review.waitFor({ state: 'detached' });
  assert.equal(writes.filter(item => item.method === 'confirm').length, 1);
  scenario = 'parent';
  await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
  await page.getByRole('button', { name: 'Parent payment requests', exact: true }).click();
  const requests = page.getByRole('dialog', { name: 'Parent payment requests' });
  await requests.getByRole('button', { name: 'Refresh parent payment requests', exact: true }).click();
  await requests.getByRole('button', { name: 'Choose parent · Parent Alpha', exact: true }).waitFor();
  await requests.getByRole('button', { name: 'Close parent payment requests', exact: true }).click();
  await page.getByRole('button', { name: 'Ask a parent to pay', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent payment requests' });
  await parent.getByRole('button', { name: /^Request payment to / }).click();
  await parent.getByRole('button', { name: 'Choose parent · Parent Alpha', exact: true }).click();
  await parent.getByLabel('Parent payment amount (INR)', { exact: true }).fill('2.50');
  await checkPhonePanel(parent, 'money-parent-request');
  await page.keyboard.press('Escape');
  await parent.waitFor({ state: 'hidden' });
  assert.equal(parentAttempts.length, 0, 'closing the draft sends nothing');
  await page.getByRole('button', { name: 'Ask a parent to pay', exact: true }).click();
  assert.equal(await parent.getByLabel('Parent payment amount (INR)', { exact: true }).inputValue(), '2.50');
  assert.equal(await parent.getByRole('button', { name: 'Choose parent · Parent Alpha' }).isDisabled(), true);
  await parent.getByRole('button', { name: 'Send parent payment request', exact: true }).click();
  await parent.getByText(/couldn't send the request/i).waitFor();
  assert.equal(await parent.getByLabel('Parent payment amount (INR)', { exact: true }).inputValue(), '2.50');
  await parent.getByRole('button', { name: 'Send parent payment request', exact: true }).click();
  try {
    await parentHeld;
    await page.keyboard.press('Escape');
    await parent.waitFor({ state: 'visible' });
    assert.equal(await parent.getByRole('button', { name: 'Close parent payment requests' }).isDisabled(), true);
  } finally {
    releaseParent();
  }
  await parent.getByText('Parent payment request sent.', { exact: true }).waitFor();
  assert.equal(parentAttempts.length, 2);
  assert.ok(parentAttempts[0].key);
  assert.equal(parentAttempts[0].key, parentAttempts[1].key);
  assert.deepEqual(parentAttempts[0].body, { parentId: 'parent-1', toUserId: 'peer', amountMinor: '250' });
  assert.deepEqual(parentAttempts[1].body, parentAttempts[0].body);
  assert.equal(writes.filter(item => item.method === 'parent').length, 1);
  await parent.getByRole('button', { name: 'Close parent payment requests', exact: true }).click();
  await page.screenshot({ path: directory + '/money-details-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: directory + '/money-details-narrow.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  console.log('PASS: real Money detail/edit/delete drawers, Escape, cancelled edit/delete without writes, confirmed deletion once, desktop/narrow layout (fixture API only).');
} finally {
  await browser.close();
}
