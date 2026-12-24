import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser } from 'playwright-core';

describe.skipIf(process.env.MEMBER_APPROVAL_WEB_TEST !== '1')('member approval screens', { timeout: 60_000 }, () => {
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
      channel: process.env.MEMBER_APPROVAL_BROWSER || (process.platform === 'win32' ? 'chrome' : undefined),
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  it('keeps the app hidden for a waiting teen', async () => {
    const page = await browser.newPage();
    await page.route('**/v1/auth/session/refresh', route => route.fulfill({ json: {
      accountState: 'WAITING_FOR_PARENT',
      accessToken: 'fixture.' + btoa(JSON.stringify({ sub: 'teen', sid: 'sid', email: 'mia@example.test', exp: 9999999999 })) + '.fixture',
    } }));
    await page.goto(origin + 'member-approval-screen.html');
    await page.getByText('Your account is waiting for a parent').waitFor();
    expect(await page.getByText('private app content').count()).toBe(0);
    await page.close();
  });

  it('accepts, declines, confirms removal and reloads the Family view', async () => {
    const page = await browser.newPage();
    const pending = { id: 'request-1', status: 'PENDING', expiresAt: '2027-01-01T00:00:00Z', child: { displayName: 'Mia', email: 'mia@example.test' } };
    await page.addInitScript(({ pending }) => {
      let accepted = false;
      window.memberApprovalSession = {
        guardianship: async () => accepted
          ? { accountState: 'ACTIVE', guardians: [], requests: [], children: [{ id: 'link-1', child: { id: 'child-1', displayName: 'Mia', email: 'mia@example.test' } }] }
          : { accountState: 'ACTIVE', guardians: [], requests: [pending], children: [] },
        answerChild: async (_id: string, decision: string) => { window.parentCall = decision; accepted = true; },
        endLink: async () => { window.parentCall = 'remove'; accepted = false; },
      };
    }, { pending });
    await page.goto(origin + 'member-approval-screen.html?guardian');
    await page.getByText('Mia · mia@example.test', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Decline Mia' }).click();
    expect(await page.evaluate(() => window.parentCall)).toBe('decline');
    await page.reload();
    await page.getByText('Mia · mia@example.test', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Accept Mia' }).click();
    expect(await page.evaluate(() => window.parentCall)).toBe('accept');
    await page.getByRole('button', { name: 'Remove link with Mia' }).click();
    expect(await page.getByRole('button', { name: 'Confirm remove link' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Confirm remove link' }).click();
    expect(await page.evaluate(() => window.parentCall)).toBe('remove');
    expect(await page.evaluate(() => window.familyReloaded)).toBe(true);
    await page.close();
  });

  it.each([
    [400, 'Use your parent’s email, not your own.'],
    [403, 'A parent must be 18 or older.'],
    [404, 'Request not found.'],
    [409, 'Request closed, or two parents already asked.'],
    [429, 'Try again tomorrow.'],
  ])('shows approval guidance for HTTP %s', async (status, guidance) => {
    const page = await browser.newPage();
    const pending = { id: 'request-1', status: 'PENDING', child: { displayName: 'Mia', email: 'mia@example.test' } };
    await page.addInitScript(({ pending, status }) => {
      window.memberApprovalSession = {
        guardianship: async () => ({ accountState: 'ACTIVE', guardians: [], requests: [pending], children: [] }),
        answerChild: async () => { throw Object.assign(new Error('request failed'), { status }); },
        endLink: async () => {},
      };
    }, { pending, status });
    await page.goto(origin + 'member-approval-screen.html?guardian');
    await page.getByRole('button', { name: 'Accept Mia' }).click();
    await page.getByText(guidance).waitFor();
    await page.close();
  });
});
