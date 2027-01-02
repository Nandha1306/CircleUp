import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser } from 'playwright-core';

const photo = '00000000-0000-4000-8000-000000000004';
const report = (id: string, targetType: string, status = 'open') => ({
  id,
  target: { targetType, targetId: photo, reason: 'Report ' + id },
  status,
  createdAt: '2026-12-27T10:00:00.000Z',
});
// One transparent pixel.
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Needs a browser, so it runs only when asked: ADMIN_WEB_TEST=1.
describe.skipIf(process.env.ADMIN_WEB_TEST !== '1')('Admin photo reports', { timeout: 60_000 }, () => {
  let vite: ViteDevServer;
  let browser: Browser;

  beforeAll(async () => {
    vite = await createServer({
      configFile: false,
      root: fileURLToPath(new URL('./fixtures', import.meta.url)),
      server: { host: '127.0.0.1', port: 0 },
    });
    await vite.listen();
    browser = await chromium.launch({ channel: process.env.A05_BROWSER_CHANNEL || undefined });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  it('shows the photo only on request and removes it with a reason', async () => {
    const sent: { path: string; body: unknown; authorization?: string }[] = [];
    let previews: number[] = [200, 404];
    const page = await browser.newPage();

    await page.route('**/v1/**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      sent.push({ path, body: request.postDataJSON(), authorization: request.headers().authorization });

      if (path === '/v1/admin/users/names') {
        return route.fulfill({ json: { items: [{ id: photo, displayName: 'Pavi' }] } });
      }

      if (path.endsWith('/preview')) {
        const [status, ...rest] = previews;
        previews = rest;
        return route.fulfill(status === 200 ? { contentType: 'image/png', body: image } : { status, json: {} });
      }
      if (path.endsWith('/remove')) return route.fulfill({ status: 204 });
      if (path.endsWith('/resolve')) return route.fulfill({ status: 409, json: {} });

      return route.fulfill({ json: { items: [report('photo-report', 'photo'), report('user-report', 'user')] } });
    });

    await page.goto(vite.resolvedUrls!.local[0] + 'admin-reports-screen.html');

    // Only the photo report offers it, and nothing is loaded before the press.
    const show = page.getByRole('button', { name: 'Show photo' });
    await page.getByRole('rowheader', { name: 'Pavi' }).waitFor();
    await page.getByRole('row', { name: /photo/ }).getByRole('button', { name: 'Review' }).click();
    await show.waitFor();
    expect(await show.count()).toBe(1);
    expect(sent.some(request => request.path.endsWith('/preview'))).toBe(false);

    await show.click();
    const picture = page.getByRole('img', { name: 'Reported photo' });
    await picture.waitFor();
    expect(await picture.evaluate((element: HTMLImageElement) => element.decode().then(() => element.naturalWidth))).toBe(1);
    expect(sent.at(-1)).toMatchObject({
      path: `/v1/admin/photos/${photo}/preview`,
      authorization: 'Bearer test-admin-token',
    });

    await page.getByRole('button', { name: 'Hide photo' }).click();
    expect(await picture.count()).toBe(0);

    await show.click();
    await page.getByText('its report is already closed').waitFor();
    expect(await picture.count()).toBe(0);

    // A removal needs a reason.
    await page.getByRole('button', { name: 'Remove photo' }).click();
    const confirm = page.getByRole('button', { name: 'Confirm remove' });
    expect(await confirm.isDisabled()).toBe(true);
    await page.getByLabel('Reason for removal').fill('Shared without permission');
    await confirm.click();
    await page.getByText('If this report is still open, the photo was already deleted').waitFor();
    expect(sent.at(-1)).toMatchObject({
      path: `/v1/admin/photos/${photo}/remove`,
      body: { reason: 'Shared without permission' },
    });

    // Closing by hand after the automatic close gives a clear message.
    await page.getByRole('button', { name: 'Resolve' }).first().click();
    await page.getByLabel('Reason').fill('Removed');
    await page.getByRole('button', { name: 'Confirm resolve' }).click();
    await page.getByText('This report is already closed').waitFor();
    await page.close();
  });
});
