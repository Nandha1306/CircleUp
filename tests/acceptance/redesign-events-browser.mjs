import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const origin = process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
mkdirSync('.tmp/redesign-evidence', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  let saved;
  let conflict = false;
  let cancellations = 0;
  let createBody;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/events') && request.method() === 'GET') return json({ items: saved ? [saved] : [] });
    if (path.endsWith('/events') && request.method() === 'POST') {
      createBody = request.postDataJSON();
      saved = { id: 'fixture-event', organizerId: 'fixture-user', canManage: true, version: 1, details: createBody, rsvpCounts: { yes: 1, maybe: 0, no: 0 } };
      return json(saved, 201);
    }
    if (path.endsWith('/rsvps')) return json({ items: [{ userId: 'fixture-user', choice: 'yes' }] });
    if (path.endsWith('/rsvp')) return json({ ...saved, rsvpCounts: { yes: 2, maybe: 0, no: 0 } });
    if (path.endsWith('/cancel')) {
      cancellations++;
      saved = { ...saved, cancelledAt: new Date().toISOString(), version: saved.version + 1 };
      return json(saved);
    }
    if (path.endsWith('/fixture-event') && request.method() === 'PUT') {
      if (conflict) return json({ code: 'VERSION_CONFLICT' }, 409);
      const body = request.postDataJSON();
      saved = { ...saved, details: body, version: saved.version + 1 };
      return json(saved);
    }
    if (path.endsWith('/fixture-event')) return json(saved);
    return json({ items: [] });
  });
  await page.goto(origin + '/tests/fixtures/redesign-screen.html?events');
  await page.getByText('No events yet', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'New event', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'New event', exact: true });
  await form.getByLabel('Event title', { exact: true }).fill('Sunset walk');
  await form.getByLabel('Place', { exact: true }).fill('Riverside');
  await form.getByLabel('Date', { exact: true }).fill('2027-06-20');
  await form.getByLabel('Start time', { exact: true }).fill('17:30');
  await page.screenshot({ path: '.tmp/redesign-evidence/events-create.png', fullPage: true });
  await form.getByRole('button', { name: 'Create event', exact: true }).click();
  await form.waitFor({ state: 'detached' });
  assert.equal(createBody.title, 'Sunset walk');
  assert.deepEqual(createBody.reminderMinutes, [60]);
  await page.getByRole('heading', { name: 'Sunset walk', exact: true }).waitFor();
  await page.getByRole('button', { name: 'RSVP Yes', exact: true }).click();
  await page.getByRole('button', { name: 'Edit event', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit event', exact: true });
  await edit.getByLabel('Event title', { exact: true }).fill('Evening walk');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await edit.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Evening walk', exact: true }).waitFor();
  await page.screenshot({ path: '.tmp/redesign-evidence/events-details.png', fullPage: true });
  await page.getByRole('button', { name: 'Edit event', exact: true }).click();
  conflict = true;
  await edit.getByLabel('Event title', { exact: true }).fill('Stale edit');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByText('Someone else changed this event. Cancel to see the latest details, then edit again.', { exact: true }).waitFor();
  assert.equal(saved.details.title, 'Evening walk');
  await edit.getByRole('button', { name: 'Close', exact: true }).click();
  conflict = false;
  const cancelEvent = page.getByRole('button', { name: 'Cancel event', exact: true });
  await cancelEvent.click();
  await page.getByRole('dialog', { name: 'Cancel this event?', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await cancelEvent.evaluate(element => element === document.activeElement), true, 'Escape restores focus to the cancel action');
  assert.equal(cancellations, 0);
  await page.getByRole('button', { name: 'Cancel event', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel the event', exact: true }).click();
  await page.getByText('Cancelled', { exact: true }).waitFor();
  assert.equal(cancellations, 1);
  assert.equal(await page.getByRole('button', { name: 'RSVP Yes', exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.tmp/redesign-evidence/events-cancelled-narrow.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  console.log('PASS: Events empty/create/RSVP/edit/conflict/cancel confirmation/cancelled/narrow layout (fixture API only).');
} finally {
  await browser.close();
}
