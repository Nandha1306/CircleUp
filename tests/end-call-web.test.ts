import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';

// Keyboard focus needs a real browser, so this runs only when asked: CALL_END_WEB_TEST=1.
describe.skipIf(process.env.CALL_END_WEB_TEST !== '1')('Ending a call for everyone', { timeout: 60_000 }, () => {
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

  /** Start a call on the fake services and open the question with the keyboard. */
  async function ask(): Promise<Page> {
    const page = await browser.newPage();
    await page.goto(origin + 'end-call-screen.html');
    await page.getByRole('button', { name: 'Start audio call' }).click();
    await page.getByRole('button', { name: 'End for everyone' }).press('Enter');
    await page.getByText('End the call for everyone?').waitFor();
    return page;
  }

  const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);
  const ended = (page: Page) => page.evaluate(() => (window as unknown as { ended: number }).ended);

  it('keeps the call and the keyboard place on Keep talking', async () => {
    const page = await ask();
    expect(await focused(page)).toBe('Keep talking');

    await page.keyboard.press('Enter');

    await page.getByRole('button', { name: 'Leave call' }).waitFor();
    expect(await focused(page)).toBe('End for everyone');
    expect(await ended(page)).toBe(0);
    await page.close();
  });

  it('asks again after a failed try and ends on End call', async () => {
    const page = await ask();
    await page.evaluate(() => { (window as unknown as { failEnd: boolean }).failEnd = true; });

    await page.getByRole('button', { name: 'End call' }).press('Enter');
    await page.getByRole('alert').waitFor();
    expect(await focused(page)).toBe('Keep talking');

    await page.getByRole('button', { name: 'End call' }).click();
    await page.getByRole('button', { name: 'Start audio call' }).waitFor();
    expect(await ended(page)).toBe(2);
    await page.close();
  });
});
