import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';

const items = Array.from({ length: 40 }, (_, index) => ({
  id: 'm' + (40 - index),
  senderId: 'a',
  body: 'Message ' + (40 - index),
  createdAt: '2027-01-15T12:00:00Z',
}));

// Scrolling needs real layout, so this runs only when asked: CHAT_WEB_TEST=1.
describe.skipIf(process.env.CHAT_WEB_TEST !== '1')('Web chat scroll position', { timeout: 60_000 }, () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let origin: string;

  beforeAll(async () => {
    vite = await createServer({
      configFile: false,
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

  /** Open the chat with its tab hidden and wait until the messages are in the page. */
  async function open(): Promise<Page> {
    const page = await browser.newPage();
    await page.route('**/v1/**', route => route.fulfill({ json: { items } }));
    await page.goto(origin + 'chat-scroll-screen.html');
    await page.getByText('Message 40', { exact: true }).waitFor({ state: 'attached' });
    return page;
  }

  /** How far the thread is from its top and from its end, after the browser has laid it out. */
  const position = (page: Page) => page.locator('.cc-thread').evaluate(async thread => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));

    return {
      top: thread.scrollTop,
      below: thread.scrollHeight - thread.clientHeight - thread.scrollTop,
      scrollable: thread.scrollHeight > thread.clientHeight,
    };
  });

  it('shows the newest message when the tab is opened after loading', async () => {
    const page = await open();

    await page.getByRole('button', { name: 'Toggle chat tab' }).click();

    const shown = await position(page);
    expect(shown.scrollable).toBe(true);
    expect(shown.below).toBeLessThan(2);
    await page.close();
  });

  it('leaves someone reading older messages where they are when the thread is resized', async () => {
    const page = await open();
    await page.getByRole('button', { name: 'Toggle chat tab' }).click();
    await position(page);

    await page.locator('.cc-thread').evaluate(thread => { thread.scrollTop = 0; });
    await page.setViewportSize({ width: 420, height: 600 });
    await page.locator('.cc-thread').evaluate(thread => { (thread as HTMLElement).style.maxHeight = '10rem'; });

    expect((await position(page)).top).toBe(0);
    await page.close();
  });
});
