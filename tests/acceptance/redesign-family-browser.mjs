import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

// Synthetic family responses; no real parent or child data is read or changed.
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const directory = '.tmp/redesign-evidence';
mkdirSync(directory, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const child = { id: 'child-fixture', displayName: 'Fixture child', groups: [{ id: 'class-fixture', name: 'Class 8B', status: 'active', memberCount: 8, role: 'member', teacherMaySeeLocation: false }] };
  const writes = [];
  await page.route('**/v1/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = value => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    if (path === '/v1/groups/children') return json({ items: [child] });
    if (path === '/v1/groups/join-approvals') return json({ items: [], mine: [] });
    if (path.endsWith('/parent-lock')) return json({ enabled: false, enabledByMe: false });
    if (path === '/v1/parent-payment-requests') return json({ items: [] });
    if (path.endsWith('/location') && request.method() === 'PUT') {
      writes.push({ path, method: request.method() });
      child.groups[0].teacherMaySeeLocation = true;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/groups/class-fixture') && request.method() === 'DELETE') {
      writes.push({ path, method: request.method() });
      child.groups = [];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto((process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190') + '/tests/fixtures/redesign-screen.html?family');
  await page.getByRole('button', { name: 'Fixture child’s settings', exact: true }).click();
  const remove = page.getByRole('button', { name: 'Remove Fixture child from Class 8B', exact: true });
  await remove.click();
  assert.equal(writes.length, 0);
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  assert.equal(writes.length, 0);
  await page.getByRole('button', { name: 'Let the teacher of Class 8B see Fixture child when they share', exact: true }).click();
  await page.getByRole('button', { name: 'Stop the teacher of Class 8B seeing Fixture child', exact: true }).waitFor();
  assert.equal(writes.length, 1);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Payments', exact: true }).click();
  await page.getByText('No payment requests.', { exact: true }).waitFor();
  assert.equal(await remove.isVisible(), false);
  await page.getByRole('button', { name: 'Children', exact: true }).click();
  await page.getByRole('button', { name: 'Fixture child’s settings', exact: true }).click();
  await remove.click();
  await page.getByRole('button', { name: 'Yes, remove', exact: true }).click();
  await page.getByText('Fixture child · Not in any circle', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(writes.filter(item => item.method === 'DELETE').length, 1);
  await page.screenshot({ path: directory + '/family-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: directory + '/family-narrow.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole('button', { name: 'Parent links and handover', exact: true }).click();
  await page.getByText('Parent link fixture', { exact: true }).waitFor();
  const guardian = await browser.newPage();
  guardian.on('pageerror', error => errors.push(error.message));
  const handovers = [];
  const childLink = {
    id: '00000000-0000-4000-8000-000000000001', status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z',
    child: { id: '00000000-0000-4000-8000-000000000002', displayName: 'Fixture child', email: 'child@example.test' },
  };
  await guardian.route('**/v1/auth/**', route => {
    const request = route.request();
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/replacement')) {
      handovers.push(request.postDataJSON());
      childLink.replacement = { id: '00000000-0000-4000-8000-000000000003', email: 'new@example.test', expiresAt: '2090-01-01T00:00:00Z' };
      return route.fulfill({ status: 204 });
    }
    if (new URL(request.url()).pathname === '/v1/auth/guardianship') return route.fulfill({
      contentType: 'application/json', body: JSON.stringify({ accountState: 'ACTIVE', guardians: [], requests: [], children: [childLink] }),
    });
    return route.fulfill({ status: 404 });
  });
  await guardian.goto((process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190') + '/tests/fixtures/redesign-screen.html?guardian');
  const handover = guardian.getByRole('button', { name: 'Hand over to another parent' });
  await handover.click();
  await guardian.getByLabel('New parent email').fill('new@example.test');
  await guardian.keyboard.press('Escape');
  assert.equal(handovers.length, 0);
  assert.equal(await handover.evaluate(element => document.activeElement === element), true);
  await handover.click();
  await guardian.getByLabel('New parent email').fill('new@example.test');
  await guardian.getByRole('button', { name: 'Send handover request' }).click();
  await guardian.getByRole('button', { name: 'View pending handover' }).click();
  await guardian.getByText('Waiting for new@example.test to accept').waitFor();
  assert.deepEqual(handovers, [{ email: 'new@example.test' }]);
  await guardian.close();
  assert.deepEqual(errors, []);
  console.log('PASS: family tabs, child location consent, removal cancel/confirm, empty payments, desktop/narrow layout (fixture API only).');
} finally {
  await browser.close();
}
