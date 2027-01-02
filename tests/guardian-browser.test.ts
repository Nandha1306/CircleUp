import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { guardianUiFixture } from './helpers/guardian-ui-fixture';
import { PublicActorVerifier } from '../packages/member-auth/server';

const database = process.env.CU113_TEST_URL;
async function signup(page: Page, origin: string, fixture: Awaited<ReturnType<typeof guardianUiFixture>>,
  email: string, name: string, birth: string, open = true) {
  if (open) await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send code', exact: true }).click();
  await page.getByText('Code sent. Check your email.', { exact: true }).waitFor();
  await page.getByLabel('Verification code', { exact: true }).fill(fixture.code(email));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Display name', { exact: true }).fill(name);
  await page.getByLabel('Date of birth (YYYY-MM-DD)', { exact: true }).fill(birth);
  await page.getByLabel('Country code', { exact: true }).fill('QT');
  await page.getByRole('button', { name: 'I accept the terms and privacy policy' }).click();
  const response = page.waitForResponse(value => value.url().endsWith('/v1/auth/otp/verify'));
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  return (await response).json();
}
describe.skipIf(!database || process.env.CU113_BROWSER_TEST !== '1')('CU-113 with actual Identity, PostgreSQL and browser cookies', () => {
  it('keeps teen signup waiting, saves/cancels requests, records explicit parent consent and activates via refresh', async () => {
    const fixture = await guardianUiFixture(database!);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      const bundle = await build({ entryPoints: ['tests/fixtures/guardian-screen.tsx'], bundle: true, write: false,
        format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
      const origin = await fixture.serve(bundle.outputFiles[0].text);
      browser = await chromium.launch({ channel: process.env.CU113_BROWSER_CHANNEL ?? 'chrome', headless: true });
      const teenContext = await browser.newContext({ ignoreHTTPSErrors: true });
      const parentContext = await browser.newContext({ ignoreHTTPSErrors: true });
      const teen = await teenContext.newPage();
      const parent = await parentContext.newPage();
      const errors: string[] = [];
      teen.on('pageerror', error => errors.push(error.message)); parent.on('pageerror', error => errors.push(error.message));
      let waitingRefreshes = 0;
      teen.on('request', request => { if (request.url().endsWith('/v1/auth/session/refresh')) waitingRefreshes++; });
      const teenEmail = 'teen@example.test';
      const parentEmail = 'parent@example.test';
      const waiting = await signup(teen, origin, fixture, teenEmail, 'Mia', `${new Date().getUTCFullYear() - 15}-01-01`);
      expect(waiting.accountState).toBe('WAITING_FOR_PARENT');
      expect(waiting.refreshToken).toBeUndefined();
      await teen.getByText('Parent approval is needed before you can use CircleUp.', { exact: true }).waitFor();
      // The shared sign-in now restores cookies on mount. Reload must restore a
      // limited waiting session, and parent-link reads must not rotate it again.
      const signupRefreshes = waitingRefreshes;
      await teen.reload();
      await teen.getByText('Parent approval is needed before you can use CircleUp.', { exact: true }).waitFor();
      expect(waitingRefreshes).toBe(signupRefreshes + 1);
      const restoredRefreshes = waitingRefreshes;
      expect(await teen.getByRole('heading', { name: 'Member workspace' }).count()).toBe(0);
      await expect(fixture.sessions.authenticate(waiting.accessToken)).rejects.toMatchObject({ status: 403 });
      await expect(new PublicActorVerifier(fixture.keys.configuration).verify(waiting.accessToken)).rejects.toThrow();
      await teen.getByLabel('Parent email', { exact: true }).fill(parentEmail);
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).waitFor();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).click();
      await teen.getByText('No open parent requests yet.', { exact: true }).waitFor();
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).waitFor();
      expect(waitingRefreshes).toBe(restoredRefreshes);

      await signup(parent, origin, fixture, parentEmail, 'Parent', '1980-01-01');
      await parent.getByText(/^Request from Mia/).waitFor();
      expect(await parent.getByRole('button', { name: 'Accept request', exact: true }).count()).toBe(0);
      await parent.getByRole('button', { name: 'I agree to this consent statement', exact: true }).click();
      await parent.getByRole('button', { name: 'Accept request', exact: true }).click();
      await parent.getByText('Child: Mia (ACTIVE)', { exact: true }).waitFor();
      const refreshResponse = teen.waitForResponse(value => value.url().endsWith('/v1/auth/session/refresh'));
      await teen.getByRole('button', { name: 'Check approval', exact: true }).click();
      const activated = await (await refreshResponse).json();
      await teen.getByRole('heading', { name: 'Member workspace', exact: true }).waitFor();
      expect((await fixture.sessions.authenticate(activated.accessToken)).email).toBe(teenEmail);
      expect((await fixture.pool.query("SELECT action FROM identity.guardian_consents WHERE action='GRANTED'")).rows).toHaveLength(1);

      // An approved teen can add a second parent; the form then hides because two is the limit.
      await teen.getByLabel('Parent email', { exact: true }).fill('second@example.test');
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByText('Parent: second@example.test (PENDING)', { exact: true }).waitFor();
      expect(await teen.getByLabel('Parent email', { exact: true }).count()).toBe(0);
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).click();
      await teen.getByLabel('Parent email', { exact: true }).waitFor();
      expect(await parent.getByLabel('Parent email', { exact: true }).count()).toBe(0);

      mkdirSync('.tmp', { recursive: true });
      await parent.screenshot({ path: '.tmp/cu113-parent-links.png', fullPage: true });
      await parent.getByRole('button', { name: 'End parent link', exact: true }).click();
      await parent.getByRole('button', { name: 'Confirm end parent link', exact: true }).click();
      await parent.getByText('No open parent requests or links.', { exact: true }).waitFor();
      await teen.getByRole('button', { name: 'Refresh parent links', exact: true }).click();
      await teen.getByRole('button', { name: 'Send code', exact: true }).waitFor();
      await expect(fixture.sessions.authenticate(activated.accessToken)).rejects.toThrow();
      expect((await fixture.pool.query("SELECT action FROM identity.guardian_consents WHERE action='WITHDRAWN'")).rows).toHaveLength(1);
      // Shorten only this fixture's consumed OTP cooldown to test a new login on the same mounted owner.
      await fixture.pool.query("UPDATE identity.email_challenges SET resend_at=now()-interval '1 second' WHERE email=$1", [teenEmail]);
      const again = await signup(teen, origin, fixture, teenEmail, 'Mia', `${new Date().getUTCFullYear() - 15}-01-01`, false);
      expect(again.accountState).toBe('WAITING_FOR_PARENT');
      await teen.getByText('No open parent requests yet.', { exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally { await browser?.close(); await fixture.close(); }
  }, 90000);

  it('lets the parent refresh and decline, and lets a teen retry a closed or expired request', async () => {
    const fixture = await guardianUiFixture(database!);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      const bundle = await build({ entryPoints: ['tests/fixtures/guardian-screen.tsx'], bundle: true, write: false,
        format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
      const origin = await fixture.serve(bundle.outputFiles[0].text);
      browser = await chromium.launch({ channel: process.env.CU113_BROWSER_CHANNEL ?? 'chrome', headless: true });
      const parentContext = await browser.newContext({ ignoreHTTPSErrors: true });
      const teenContext = await browser.newContext({ ignoreHTTPSErrors: true });
      const parent = await parentContext.newPage(); const teen = await teenContext.newPage();
      await signup(parent, origin, fixture, 'parent@example.test', 'Parent', '1980-01-01');
      await parent.getByText('No open parent requests or links.', { exact: true }).waitFor();
      await signup(teen, origin, fixture, 'teen@example.test', 'Leo', `${new Date().getUTCFullYear() - 15}-01-01`);
      await teen.getByLabel('Parent email', { exact: true }).fill('parent@example.test');
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).waitFor();
      await parent.getByRole('button', { name: 'Refresh parent links', exact: true }).click();
      await parent.getByText(/^Request from Leo/).waitFor();
      await parent.getByRole('button', { name: 'Decline request', exact: true }).click();
      await parent.getByText('No open parent requests or links.', { exact: true }).waitFor();
      await teen.getByRole('button', { name: 'Check approval', exact: true }).click();
      await teen.getByText('No open parent requests yet.', { exact: true }).waitFor();
      expect((await fixture.pool.query("SELECT action FROM identity.guardian_consents WHERE action='DECLINED'")).rows).toHaveLength(1);
      expect((await fixture.pool.query("SELECT action FROM identity.guardian_consents WHERE action='GRANTED'")).rows).toHaveLength(0);
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).waitFor();
      await fixture.pool.query("UPDATE identity.guardian_links SET expires_at=now()-interval '1 second' WHERE status='PENDING'");
      await teen.getByRole('button', { name: 'Check approval', exact: true }).click();
      await teen.getByText('No open parent requests yet.', { exact: true }).waitFor();
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByRole('button', { name: 'Cancel pending request', exact: true }).waitFor();
      expect((await fixture.pool.query("SELECT status FROM identity.guardian_links WHERE status='EXPIRED'")).rows).toHaveLength(1);
      await teen.getByLabel('Parent email', { exact: true }).fill('teen@example.test');
      await teen.getByRole('button', { name: 'Save parent request', exact: true }).click();
      await teen.getByText('Enter your parent’s email, not your own.', { exact: true }).waitFor();
      expect(await teen.getByRole('heading', { name: 'Member workspace' }).count()).toBe(0);
    } finally { await browser?.close(); await fixture.close(); }
  }, 90000);
});

// The screen alone with an in-memory API: it needs a browser but no database.
const handoverScreen = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ParentLinking } from './packages/member-ui/guardians';

const link = { id: 'link', status: 'ACTIVE', createdAt: '2026-12-24T00:00:00.000Z' };
const child = { ...link, child: { id: 'teen', displayName: 'Mia', email: 'teen@example.test' } };
const request = { ...child, id: 'request', status: 'PENDING', expiresAt: '2027-01-06T12:00:00.000Z' };
let data = { accountState: 'ACTIVE', guardians: [], requests: [request], children: [child] };
const api = {
  overview: async () => data,
  replace: async (id, email) => {
    const replacement = { id: 'handover', email, expiresAt: '2026-12-31T00:00:00.000Z' };
    data = { ...data, children: [{ ...child, replacement }] };
  },
  end: async id => {
    if (id !== 'handover') throw new Error('Only the handover may be ended');
    data = { ...data, children: [child] };
  },
};
const controls = {
  Line: ({ text }) => <p>{text}</p>,
  Field: ({ label, value, change }) =>
    <label>{label}<input value={value} onChange={event => change(event.target.value)} /></label>,
  Button: ({ label, press, disabled }) => <button disabled={disabled} onClick={press}>{label}</button>,
};
createRoot(document.getElementById('root'))
  .render(<ParentLinking {...controls} api={api} waiting={false} />);
`;

describe.skipIf(process.env.CU113_BROWSER_TEST !== '1')('parent handover screen', () => {
  it('asks for the new parent, shows who is waited for and cancels the handover', async () => {
    const bundle = await build({ stdin: { contents: handoverScreen, loader: 'jsx', resolveDir: '.' },
      bundle: true, write: false, format: 'iife', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' } });
    const browser = await chromium.launch({ channel: process.env.CU113_BROWSER_CHANNEL ?? 'chrome', headless: true });
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setContent('<div id="root"></div>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });

      const day = await page.evaluate(() => new Date('2027-01-06T12:00:00.000Z').toLocaleDateString());
      await page.getByText(`Request from Mia · expires ${day}`, { exact: true }).waitFor();

      await page.getByRole('button', { name: 'Hand over to another parent', exact: true }).click();
      await page.getByText('You stay linked until the new parent accepts.', { exact: true }).waitFor();
      await page.getByLabel('New parent email', { exact: true }).fill('next@example.test');
      await page.getByRole('button', { name: 'Send handover request', exact: true }).click();
      await page.getByText('Waiting for next@example.test to accept', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Cancel handover', exact: true }).click();
      await page.getByRole('button', { name: 'Hand over to another parent', exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 60000);
});
