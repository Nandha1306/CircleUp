import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const values = {
  expenses: { enabled: true },
  events: { enabled: true },
  calls: { enabled: true, callMaxParticipants: 8, callMaxSeconds: 3600 },
};

// Needs a browser, so it runs only when asked. Replies are fakes: the DB tests cover the services.
describe.skipIf(process.env.POLICY_HISTORY_SCREEN_TEST !== '1')('policy history screen', () => {
  // Every request is answered below. The editor's retry keys need a secure origin, such as localhost.
  const origin = 'http://localhost/';
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    const bundle = await build({
      entryPoints: ['tests/fixtures/expense-policy-screen.tsx'],
      bundle: true,
      write: false,
      format: 'esm',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      // The page shares a module with the workspace, which brings its stylesheet.
      loader: { '.css': 'empty' },
    });

    script = bundle.outputFiles[0].text;
    browser = await chromium.launch({
      channel: process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
    });
  }, 60_000);

  afterAll(() => browser?.close(), 60_000);

  it.each(['expenses', 'events', 'calls'] as const)('lists and restores %s versions', async domain => {
    const scope = { type: 'region', id: 'IN' };
    const view = (version: number, enabled: boolean) =>
      ({ scope, version: 'v' + version, values: { ...values[domain], enabled } });
    const entry = (version: number, enabled: boolean, reason: string) => ({
      id: String(version),
      version,
      actorId: 'synthetic-admin',
      reason,
      before: view(version - 1, !enabled),
      after: view(version, enabled),
      createdAt: '2026-12-27T00:00:00.000Z',
    });
    const sent: { method: string; url: string; body: unknown; match?: string; key?: string }[] = [];
    const page = await browser.newPage();

    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());

      if (url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><div id="root"></div><script type="module" src="/screen.js"></script>',
        });
      }
      if (url.pathname === '/screen.js') {
        return route.fulfill({ contentType: 'text/javascript', body: script });
      }
      if (url.pathname === '/fixture/session') {
        return route.fulfill({ json: { accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 60 } });
      }

      const path = '/v1/admin/policies/' + domain;
      if (!url.pathname.startsWith(path)) return route.fulfill({ status: 404, json: {} });

      sent.push({
        method: request.method(),
        url: url.pathname.slice(path.length) + url.search,
        body: request.postDataJSON(),
        match: request.headers()['if-match'],
        key: request.headers()['idempotency-key'],
      });

      if (url.pathname === path + '/rollback') return route.fulfill({ json: view(4, false) });
      if (url.pathname === path) return route.fulfill({ json: view(3, true) });
      if (url.searchParams.has('before')) {
        return route.fulfill({ json: { items: [entry(2, false, 'Older change')] } });
      }

      return route.fulfill({ json: { items: [entry(3, true, 'Newer change')], nextCursor: '3' } });
    });

    await page.goto(origin + '?domain=' + domain);
    await page.getByLabel('Scope').selectOption('region');
    await page.getByLabel('Region code').fill('IN');
    await page.getByRole('button', { name: 'Load policy', exact: true }).click();
    await page.getByRole('button', { name: 'Load policy history' }).click();
    await page.getByText('Newer change').waitFor();
    await page.getByRole('button', { name: 'More history' }).click();
    await page.getByText('Older change').waitFor();

    // A restore needs a reason first.
    const older = page.getByRole('article').filter({ hasText: 'Older change' });
    const button = older.getByRole('button', { name: 'Restore version' });
    expect(await button.isDisabled()).toBe(true);
    await page.getByLabel('Reason for change').fill('Undo a mistake');
    await button.click();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.getByText('Version v4', { exact: true }).waitFor();
    await page.getByText('Previous values restored as a new version.').waitFor();
    expect(await page.getByLabel('enabled', { exact: true }).isChecked()).toBe(false);

    expect(sent.map(request => request.method + ' ' + request.url)).toEqual([
      'GET ?scopeType=region&scopeId=IN',
      'GET /history?scopeType=region&scopeId=IN',
      'GET /history?scopeType=region&scopeId=IN&before=3',
      'POST /rollback',
    ]);
    expect(sent[3]).toMatchObject({
      body: { scope, version: 'v2', expectedVersion: 'v3', reason: 'Undo a mistake' },
      match: '"v3"',
      key: expect.any(String),
    });
    await page.close();
  }, 30_000);
});
