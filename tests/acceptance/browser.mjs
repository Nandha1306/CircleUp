// Run against built assets with all network requests intercepted inside a fresh context.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const paths = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8')).paths;
const browser = await chromium.launch({ channel: process.env.NI_BROWSER || 'chrome' });

try {
  for (const app of ['web', 'admin']) {
    const page = await browser.newPage({
      viewport: { width: app === 'web' ? 390 : 1280, height: 900 },
    });

    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    let fault,
      challenge = false;

    const writes = [];
    const session = { accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 900 };

    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== 'https://fixture.test') return route.abort();

      if (!url.pathname.startsWith('/v1/')) {
        if (url.pathname !== '/' && !/^\/assets\/[\w.-]+$/.test(url.pathname)) return route.abort();
        return route.fulfill({
          path: 'apps/' + app + '/dist' + (url.pathname === '/' ? '/index.html' : url.pathname),
        });
      }

      const path = url.pathname.slice(3);
      const body = req.postDataJSON();
      const authorization = req.headers().authorization;

      if (path.startsWith('/auth/')) {
        if (authorization) errors.push('Unexpected authorization on Identity cookie route');
      } else if (authorization !== 'Bearer ' + session.accessToken) {
        errors.push('Missing or stale bearer token');
        return route.fulfill({ status: 401, json: {} });
      }

      if (path === '/auth/session/refresh') session.accessToken = 'rotated';
      if (req.headers()['x-circleup-client'] !== 'web') errors.push('Missing client');
      if (fault)
        return fault === 'offline' ? route.abort() : route.fulfill({ status: fault, json: {} });

      if (path === '/auth/otp/verify') {
        if (app === 'web' && body.profile?.region !== 'IN') errors.push('Missing signup profile');
        return route.fulfill({
          json: challenge
            ? {
                method: 'totp',
                challengeId: '00000000-0000-4000-8000-000000000004',
                expiresAt: new Date(Date.now() + 60000).toISOString(),
              }
            : session,
        });
      }

      if (path === '/auth/admin/mfa' || path === '/auth/session/refresh')
        return route.fulfill({ json: session });
      if (path === '/notifications')
        return route.fulfill({
          json: url.search
            ? { items: [] }
            : {
                items: [
                  {
                    id: '00000000-0000-4000-8000-000000000004',
                    title: 'Test invite',
                    createdAt: new Date().toISOString(),
                    read: false,
                  },
                ],
                nextCursor: 'next',
              },
        });

      if (req.method() === 'PUT' && path.startsWith('/admin/policies/')) {
        writes.push([path, body, req.headers()['idempotency-key']]);
        return route.fulfill({ json: { scope: body.scope, version: 'v3', values: body.values } });
      }

      const responses = paths[path]?.[req.method().toLowerCase()]?.responses;
      const status = responses ? Number(Object.keys(responses)[0]) : 204;
      return route.fulfill({
        status,
        json: responses?.[status].content?.['application/json'].example,
      });
    });

    const click = name => page.getByRole('button', { name, exact: true }).click();
    const fill = (label, value) => page.getByLabel(label).fill(value);
    const see = text => page.getByText(text).first().waitFor();
    await page.goto('https://fixture.test');
    await fill('Email', 'fixture@example.org');
    if (app === 'web') await page.getByLabel('New member').check();
    await click('Request email code');
    await fill('Email code', '012345');

    if (app === 'web') {
      await fill('Display name', 'Fixture');
      await fill('Date of birth', '2000-01-01');
      await fill('Region', 'IN');
      await page.getByLabel('I accept the terms').check();
      await click('Verify');
      await click('Refresh session');
      await see('Session refreshed');
      fault = 'offline';
      await click('Load inbox');
      await see('Cannot reach');
      fault = undefined;
      await click('Load inbox');
      await click('Mark read');
      await see('Read');
      await click('More');
      await page.getByRole('button', { name: 'More' }).waitFor({ state: 'hidden' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } else {
      await click('Verify');
      await see('Access denied');
      challenge = true;
      await click('Verify');
      await fill('Authenticator code', '654321');
      await click('Verify');

      for (const domain of ['Identity', 'Groups', 'Media', 'Location']) {
        await click('Rules');
        const history = page.getByText('History, restore and single-service editing');
        if (!(await page.getByLabel('Service').isVisible())) await history.click();
        await page.getByLabel('Service').selectOption(domain.toLowerCase());
        const editor = page.getByRole('group', { name: domain.toLowerCase() + ' policy' });
        await editor.getByRole('button', { name: 'Load policy' }).click();
        await editor.getByText('Version v2').waitFor();
        await editor.getByLabel('Reason').fill('Acceptance fixture');

        if (domain === 'Groups') {
          await page.getByLabel('Service').selectOption('location');
          await page.getByLabel('Service').selectOption('groups');
          assert.equal(await editor.getByLabel('Reason').inputValue(), 'Acceptance fixture');
        }

        if (domain === 'Media') await editor.getByRole('checkbox').uncheck();

        if (domain === 'Identity') {
          fault = 409;
          await editor.getByRole('button', { name: 'Save policy' }).click();
          await see('conflict');
          assert.ok(await editor.getByRole('button', { name: 'Save policy' }).isDisabled());
          fault = undefined;
          await editor.getByRole('button', { name: 'Reload and discard edits' }).click();
          await editor.getByLabel('Reason').fill('Retry after review');
        }

        await editor.getByRole('button', { name: 'Save policy' }).click();
        await editor.getByText('Version v3').waitFor();
        const [path, body, key] = writes.at(-1);
        assert.equal(path, '/admin/policies/' + domain.toLowerCase());
        assert.equal(body.expectedVersion, 'v2');
        assert.ok(key?.length >= 16);
        if (domain === 'Media') assert.equal(body.values.enabled, false);
      }

      fault = 403;
      await page.getByRole('group', { name: 'location policy' }).getByRole('button', { name: 'Reload and discard edits' }).click();
      await see('Access denied');
      fault = undefined;
      await click('Audit');
      await click('Load audit history');
      await see('Actor');
    }

    if (app === 'admin') {
      fault = 401;
      await click('Load audit history');
    } else {
      await click('Sign out');
    }

    await see('Request email code');
    assert.deepEqual(errors, []);
    console.log(app, 'fixture journeys passed');
    await page.close();
  }
} finally {
  await browser.close();
}
