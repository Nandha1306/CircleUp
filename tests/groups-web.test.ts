import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';

const group = {
  id: '860c632c-b062-4875-bd5a-57bd75f15ea9',
  name: 'College Friends',
  status: 'forming',
  memberCount: 2,
  ownerId: '11111111-1111-4111-8111-111111111111',
};

// Needs a browser, so it runs only when asked: GROUPS_WEB_TEST=1.
describe.skipIf(process.env.GROUPS_WEB_TEST !== '1')('Groups web screen', { timeout: 60_000 }, () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let origin: string;

  beforeAll(async () => {
    vite = await createServer({
      configFile: false,
      // Serve only the fixture folder, so Vite never scans the whole repository.
      root: fileURLToPath(new URL('./fixtures', import.meta.url)),
      server: { host: '127.0.0.1', port: 0 },
    });
    await vite.listen();
    origin = vite.resolvedUrls!.local[0];
    browser = await chromium.launch({
      channel: process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  /** Open the screen with fake Groups replies and record each request's invitation token. */
  async function open(sent: { path: string; token?: string }[]): Promise<Page> {
    const page = await browser.newPage();
    await page.route('**/v1/**', route => {
      const path = new URL(route.request().url()).pathname;
      sent.push({ path, token: route.request().headers()['invite-token'] });

      if (path === '/v1/groups/invites/preview') return route.fulfill({ json: { groupName: 'College Friends' } });
      if (path === '/v1/groups') return route.fulfill({ json: { items: [group] } });
      if (path.endsWith('/members')) {
        return route.fulfill({ json: { items: [
          { userId: group.ownerId, role: 'owner', displayName: 'Nandha' },
          { userId: '22222222-2222-4222-8222-222222222222', role: 'member', displayName: 'Pavi' },
        ] } });
      }
      return route.fulfill({ json: { items: [], mine: [] } });
    });
    await page.goto(origin + 'groups-screen.html');
    return page;
  }

  it('previews an invitation by sending its token', async () => {
    const sent: { path: string; token?: string }[] = [];
    const page = await open(sent);

    await page.getByLabel('Invitation link or token').fill('https://circleup.test/join#invite-token-123');
    await page.getByRole('button', { name: 'Preview invitation' }).click();
    await page.getByText('Invitation to College Friends').waitFor({ timeout: 10_000 });

    expect(sent.find(request => request.path === '/v1/groups/invites/preview')?.token).toBe('invite-token-123');
    await page.close();
  });

  it('labels members and owner actions with real names', async () => {
    const page = await open([]);

    await page.getByRole('button', { name: 'College Friends · 2 · forming' }).click();
    await page.getByText('Pavi · member').waitFor({ timeout: 10_000 });

    expect(await page.getByText('Nandha · owner').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Transfer ownership to Pavi' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Remove Pavi' }).count()).toBe(1);
    await page.close();
  });
});
