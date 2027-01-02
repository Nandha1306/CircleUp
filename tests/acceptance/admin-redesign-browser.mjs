import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

// Actual admin components, isolated synthetic API responses; no live admin writes.
const origin = process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
mkdirSync('.tmp/redesign-evidence', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  const auth = [];
  const writes = [];
  const placeWrites = [];
  let failMapStyle = false;
  const places = [{ id: 'place-1', name: 'Chapora Fort', address: 'Goa', latitude: 15.6, longitude: 73.7, active: true }];
  const regions = [{ code: 'IN', name: 'India' }, { code: 'GB', name: 'United Kingdom' }];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path.startsWith('/v1/auth/')) {
      auth.push(path);
      if (path.endsWith('/otp/request')) return json({ accepted: true }, 202);
      if (path.endsWith('/otp/verify') || path.endsWith('/admin/session')) return json({ accessToken: 'admin-browser-fixture-only', tokenType: 'Bearer', expiresIn: 900 });
    }
    if (path === '/v1/admin/regions') return json({ items: regions });
    if (path === '/v1/admin/places' && request.method() === 'GET') return json({ items: places });
    if (path.startsWith('/v1/admin/places') && ['POST', 'PUT'].includes(request.method())) {
      const body = request.postDataJSON();
      placeWrites.push({ path, method: request.method(), body });
      if (request.method() === 'POST') places.push({ id: 'place-2', active: true, ...body });
      else Object.assign(places.find(place => place.id === path.split('/').at(-1)), body);
      return json({});
    }
    if (path.startsWith('/v1/admin/regions/') && request.method() === 'PUT') {
      const body = request.postDataJSON();
      writes.push({ path, body });
      const code = path.split('/').at(-1);
      const existing = regions.find(region => region.code === code);
      if (existing) existing.name = body.name;
      else regions.push({ code, name: body.name });
      return json({ code, name: body.name });
    }
    if (path === '/v1/admin/policies/identity') {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        writes.push({ path, body });
        return json({ scope: body.scope, version: 'v2', values: body.values });
      }
      return json({ scope: { type: 'region', id: url.searchParams.get('scopeId') }, version: 'v1', values: { registrationAgeMin: 13, registrationAgeMax: 90 } });
    }
    if (path.includes('/totals/')) {
      const fields = path.endsWith('/accounts') ? ['active', 'suspended'] : path.endsWith('/groups') ? ['active', 'forming', 'disabled'] : path.endsWith('/reports') ? ['open'] : ['startedToday', 'activeNow'];
      return json({ scope: 'global', totals: Object.fromEntries(fields.map(field => [field, { count: 2 }])) });
    }
    if (request.method() === 'GET') return json({ items: [] });
    return json({}, 404);
  });
  // Use a small local style so this fixture never depends on the public tile service.
  await page.route('https://tiles.openfreemap.org/styles/liberty', route => failMapStyle ? route.abort() : route.fulfill({
    contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify({ version: 8, sources: {
      land: { type: 'geojson', data: { type: 'FeatureCollection', features: [{
        type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[
          [73.65, 15.55], [73.73, 15.55], [73.73, 15.65], [73.65, 15.65], [73.65, 15.55],
        ]] },
      }] } },
    }, layers: [
      { id: 'water', type: 'background', paint: { 'background-color': '#c8ddeb' } },
      { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#e7ece9' } },
    ] }),
  }));
  await page.goto(origin + '/tests/fixtures/admin-redesign.html');
  await page.getByLabel('Email', { exact: true }).fill('admin@example.test');
  await page.screenshot({ path: '.tmp/redesign-evidence/admin-email.png', fullPage: true });
  await page.getByRole('button', { name: 'Send code', exact: true }).click();
  await page.getByLabel('6-digit code', { exact: true }).fill('123456');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Enter your authenticator code', exact: true }).waitFor();
  await page.getByLabel('6-digit code', { exact: true }).fill('654321');
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await page.getByRole('navigation', { name: 'Workspace' }).waitFor();
  assert.deepEqual(auth, ['/v1/auth/otp/request', '/v1/auth/otp/verify', '/v1/auth/admin/session']);
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Regions', exact: true }).click();
  await page.getByRole('row', { name: /United Kingdom/ }).waitFor();
  await page.getByRole('button', { name: 'Add region', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add region', exact: true });
  await dialog.getByLabel('Code', { exact: true }).fill('C');
  assert.equal(await dialog.getByLabel('Code', { exact: true }).isVisible(), true);
  await dialog.getByLabel('Code', { exact: true }).fill('CA');
  await dialog.getByLabel('Name', { exact: true }).fill('Canada');
  await dialog.getByRole('button', { name: 'Save region', exact: true }).click();
  await page.getByRole('row', { name: /Canada/ }).waitFor();
  assert.deepEqual(writes[0], { path: '/v1/admin/regions/CA', body: { name: 'Canada' } });
  await page.getByRole('row', { name: /Canada/ }).getByRole('button', { name: 'Edit rules', exact: true }).click();
  const age = page.locator('.admin-region-policy-grid > section').filter({ has: page.getByRole('heading', { name: 'Age', exact: true }) });
  await age.getByRole('button', { name: 'Load policy', exact: true }).click();
  await age.getByLabel('Youngest age to sign up', { exact: true }).fill('16');
  await age.getByLabel('Reason for change', { exact: true }).fill('Fixture age change');
  await age.getByRole('button', { name: 'Save policy', exact: true }).click();
  await page.getByText('Save acknowledged. Review the returned values.', { exact: true }).waitFor();
  assert.equal(writes[1].path, '/v1/admin/policies/identity');
  assert.deepEqual(writes[1].body.scope, { type: 'region', id: 'CA' });
  assert.equal(writes[1].body.values.registrationAgeMin, 16);
  assert.equal(writes.length, 2);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: '.tmp/redesign-evidence/admin-regions.png', fullPage: true });
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Places', exact: true }).click();
  await page.getByRole('row', { name: /Chapora Fort/ }).waitFor();
  const addPlace = page.getByRole('button', { name: 'Add place', exact: true });
  await addPlace.click();
  let placeDialog = page.getByRole('dialog', { name: 'Add a place', exact: true });
  await placeDialog.waitFor();
  assert.equal(await page.getByLabel('Shown to', { exact: true }).count(), 0);
  assert.equal(await placeDialog.getByRole('region', { name: 'Recommended place preview' }).count(), 0);
  await placeDialog.getByLabel('Name', { exact: true }).fill('Riverside');
  await placeDialog.getByLabel('Address', { exact: true }).fill('Goa');
  await placeDialog.getByLabel('Latitude', { exact: true }).fill('15.6');
  await placeDialog.getByLabel('Longitude', { exact: true }).fill('73.7');
  await placeDialog.getByRole('region', { name: 'Recommended place preview' }).waitFor();
  await placeDialog.getByText('Coordinates · 15.6, 73.7', { exact: true }).waitFor();
  assert.match(await placeDialog.getByRole('link', { name: 'Open coordinates in Maps' }).getAttribute('href'), /15\.6,73\.7/);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await addPlace.evaluate(element => element === document.activeElement), true);
  assert.deepEqual(placeWrites, [], 'closing an unsaved place never writes');
  await addPlace.click();
  placeDialog = page.getByRole('dialog', { name: 'Add a place', exact: true });
  failMapStyle = true;
  await placeDialog.getByLabel('Name', { exact: true }).fill('Riverside');
  await placeDialog.getByLabel('Address', { exact: true }).fill('Goa');
  await placeDialog.getByLabel('Latitude', { exact: true }).fill('15.6');
  await placeDialog.getByLabel('Longitude', { exact: true }).fill('73.7');
  await placeDialog.getByRole('alert').waitFor();
  failMapStyle = false;
  await placeDialog.getByRole('button', { name: 'Retry map' }).click();
  assert.deepEqual(placeWrites, [], 'retrying the map does not submit the place');
  await placeDialog.locator('[data-map-tiles-ready="true"]').waitFor({ timeout: 20000 });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: '.tmp/redesign-evidence/admin-place-preview-narrow.png', fullPage: true });
  await placeDialog.getByRole('button', { name: 'Save place', exact: true }).click();
  await page.getByRole('row', { name: /Riverside/ }).waitFor();
  assert.deepEqual(placeWrites[0], { path: '/v1/admin/places', method: 'POST', body: {
    name: 'Riverside', address: 'Goa', latitude: 15.6, longitude: 73.7,
  } });
  const fortEdit = page.getByRole('row', { name: /Chapora Fort/ }).getByRole('button', { name: 'Edit', exact: true });
  await fortEdit.click();
  const editPlace = page.getByRole('dialog', { name: 'Edit place', exact: true });
  assert.equal(await editPlace.getByLabel('Latitude', { exact: true }).inputValue(), '15.6');
  await editPlace.getByLabel('Longitude', { exact: true }).fill('73.71');
  await editPlace.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await fortEdit.evaluate(element => element === document.activeElement), true);
  assert.equal(placeWrites.length, 1, 'cancel editing never writes');
  await fortEdit.click();
  await editPlace.getByLabel('Longitude', { exact: true }).fill('73.71');
  await editPlace.getByRole('button', { name: 'Save place', exact: true }).click();
  await editPlace.waitFor({ state: 'detached' });
  assert.deepEqual(placeWrites[1], { path: '/v1/admin/places/place-1', method: 'PUT', body: {
    name: 'Chapora Fort', address: 'Goa', latitude: 15.6, longitude: 73.71, active: true,
  } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.tmp/redesign-evidence/admin-narrow.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: admin email/OTP/TOTP order, region add, independent name/policy payloads, omitted Shown to, and dialog Escape (fixture API only).');
} finally {
  await browser.close();
}
