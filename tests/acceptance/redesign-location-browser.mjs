import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

// All HTTP responses, map rendering and device positions are synthetic.
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
const origin = process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190';
const pin1 = '00000000-0000-4000-8000-000000000001';
const pin2 = '00000000-0000-4000-8000-000000000002';
const shareId = '00000000-0000-4000-8000-000000000004';
let pins = [{ id: pin1, userId: 'other', expiresAt: new Date(Date.now() + 600000).toISOString(), position: { latitude: 1, longitude: 2, label: 'Old gate' } }];
let share;
let rejectPin = true;
const writes = [];
try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const fixture = window;
    fixture.fixturePositionReads = 0;
    fixture.fixtureDenied = false;
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: {
      query: async () => ({ state: fixture.fixtureDenied ? 'denied' : 'granted' }),
    } });
    const position = () => ({ timestamp: Date.now(), coords: { latitude: 1, longitude: 2, accuracy: 5 } });
    const watches = new Set();
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
      getCurrentPosition(success) { fixture.fixturePositionReads++; queueMicrotask(() => success(position())); },
      watchPosition(success) {
        fixture.fixturePositionReads++;
        const id = setTimeout(() => { if (watches.has(id)) success(position()); }, 10);
        watches.add(id);
        return id;
      },
      clearWatch(id) { watches.delete(id); clearTimeout(id); },
    } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/v1/groups/**/location**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (method === 'GET') return route.fulfill({ json: { shares: share ? [share] : [], pins } });
    writes.push({ method, path, body: req.postDataJSON() });
    if (method === 'POST' && path.endsWith('/shares')) {
      const body = req.postDataJSON();
      if (body.arrivalAlert && rejectPin) {
        rejectPin = false;
        pins = [{ ...pins[0], id: pin2, position: { ...pins[0].position, label: 'New gate' } }];
        return route.fulfill({ status: 404, json: {} });
      }
      share = { id: shareId, userId: 'fixture-user', endsAt: new Date(Date.now() + body.durationSeconds * 1000).toISOString(),
        ...(body.arrivalAlert ? { arrivalAlert: { pinId: body.arrivalAlert.pinId, label: 'New gate' } } : {}) };
      return route.fulfill({ status: 201, json: share });
    }
    if (method === 'DELETE' && path.endsWith('/arrival-alert')) {
      if (share) delete share.arrivalAlert;
    } else if (method === 'DELETE' && path.endsWith('/shares/' + shareId)) share = undefined;
    return route.fulfill({ status: 204 });
  });
  await page.goto(origin + '/tests/fixtures/redesign-location-screen.html');
  const trigger = page.getByRole('button', { name: 'Share my real location' });
  await trigger.waitFor();
  await page.getByRole('button', { name: 'Share for 15 minutes' }).click();
  await trigger.click();
  await page.getByRole('dialog', { name: 'Share your location?' }).waitFor();
  mkdirSync('.tmp/redesign-evidence', { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: '.tmp/redesign-evidence/location-consent-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.tmp/redesign-evidence/location-consent-narrow.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await page.evaluate(() => window.fixturePositionReads), 0);
  await page.keyboard.press('Escape');
  assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
  assert.deepEqual(writes, []);
  await page.getByRole('button', { name: 'Send my spot once' }).click();
  await page.getByRole('button', { name: 'Keep my spot private' }).click();
  assert.deepEqual(writes, []);
  await trigger.click();
  await page.getByLabel('Saved pin').selectOption(pin1);
  await page.getByLabel('I agree to notify eligible members').check();
  await page.getByText('other current eligible members', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Confirm real location sharing' }).click();
  await page.getByText('The saved pin or group is no longer available.', { exact: false }).waitFor();
  assert.deepEqual(writes[0].body, { durationSeconds: 900, arrivalAlert: { pinId: pin1, consent: true } });
  await trigger.click();
  await page.getByLabel('Saved pin').locator('option', { hasText: 'New gate' }).waitFor({ state: 'attached' });
  await page.getByLabel('Saved pin').selectOption(pin2);
  await page.getByLabel('I agree to notify eligible members').check();
  await page.evaluate(() => { window.fixtureDenied = true; });
  await page.getByRole('button', { name: 'Confirm real location sharing' }).click();
  await page.getByText('Location permission is required.', { exact: true }).waitFor();
  assert.equal(writes.filter(write => write.path.endsWith('/shares')).length, 1);
  await page.evaluate(() => { window.fixtureDenied = false; });
  await trigger.click();
  await page.getByLabel('Saved pin').selectOption(pin2);
  await page.getByLabel('I agree to notify eligible members').check();
  await page.getByRole('button', { name: 'Confirm real location sharing' }).click();
  await page.getByText('Location sharing is on.', { exact: true }).waitFor();
  assert.deepEqual(writes.filter(write => write.path.endsWith('/shares')).at(-1).body,
    { durationSeconds: 900, arrivalAlert: { pinId: pin2, consent: true } });
  await page.getByRole('button', { name: 'Revoke arrival alert' }).click();
  await page.getByText('Arrival alert revoked. Location sharing remains active.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Hide fixture page' }).click();
  await page.waitForFunction(() => true);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(writes.some(write => write.method === 'DELETE' && write.path.endsWith('/shares/' + shareId)), true);
  assert.deepEqual(errors, []);
  console.log('PASS: location consent, focus, cancellation, stale pin, denied permission, retry, revoke and hide-stop.');
  await context.close();
} finally {
  await browser.close();
}
