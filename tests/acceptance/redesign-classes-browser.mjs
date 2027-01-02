import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// The route responses are synthetic and no real invitations are issued.
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
const origin = process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190';
try {
  const page = await browser.newPage();
  const writes = [];
  await page.route('**/v1/groups/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/v1/groups/classes') return route.fulfill({ json: { items: [] } });
    if (path === '/v1/groups/roster' && request.method() === 'POST') {
      writes.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { group: { id: 'fixture-class', name: 'Class 8B' },
        invitations: [{ email: 'ana@example.test', link: '/join/private-fixture', emailStatus: 'off' }] } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/tests/fixtures/redesign-screen.html?classes');
  const trigger = page.getByRole('button', { name: 'New class' });
  await trigger.click();
  await page.getByLabel('Class name').fill('Class 8B');
  await page.getByLabel('Student emails, one per line').fill('ana@example.test');
  mkdirSync('.tmp/redesign-evidence', { recursive: true });
  await page.screenshot({ path: '.tmp/redesign-evidence/new-class-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.tmp/redesign-evidence/new-class-narrow.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.keyboard.press('Escape');
  assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
  assert.deepEqual(writes, []);
  await trigger.click();
  assert.equal(await page.getByLabel('Class name').inputValue(), 'Class 8B');
  assert.equal(await page.getByLabel('Student emails, one per line').inputValue(), 'ana@example.test');
  await page.getByRole('button', { name: 'Preview roster' }).click();
  await page.getByRole('button', { name: 'Create class' }).click();
  await page.getByText('Created Class 8B.', { exact: false }).waitFor();
  assert.deepEqual(writes, [{ name: 'Class 8B', roster: 'ana@example.test' }]);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh classes' }).click();
  await page.getByText('Private invitations for Class 8B').waitFor();
  await page.getByText('ana@example.test', { exact: false }).first().waitFor();
  const denied = await browser.newPage();
  await denied.route('**/v1/groups/classes', route => route.fulfill({ status: 403, json: {} }));
  await denied.goto(origin + '/tests/fixtures/redesign-screen.html?classes');
  await denied.getByText('Only teachers have classes.', { exact: false }).waitFor();
  assert.equal(await denied.getByRole('button', { name: 'New class' }).count(), 0);
  console.log('PASS: class draft, focus, preview, creation, retained invitations and teacher denial.');
} finally {
  await browser.close();
}
