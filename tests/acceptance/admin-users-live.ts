import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Secret, TOTP } from 'otpauth';
import { chromium } from 'playwright-core';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

export async function verifyAdminUsers(p: Providers, edge: string) {
  assert(process.env.NODE_ENV === 'test' && process.env.ADMIN_USERS_ACCEPTANCE === '1');
  const original = globalThis.fetch;
  const file = readFileSync(p.adminGrantsFile);
  const users = '/admin/users';
  async function call(path: string, status: number, token?: string, body?: object, key?: string) {
    const response = await p.trustedFetch(edge + '/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'X-CircleUp-Client': 'mobile',
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotency-Key': key }),
      },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, status, path.split('?')[0].replace(/\/[0-9a-f-]{36}/, '/target') + ' got ' + response.status + ' expected ' + status);
    return status < 300 ? response.json() : undefined;
  }
  const cooldown = (email: string) => p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
  async function login(email: string, status: number) {
    await cooldown(email);
    await call('/auth/otp/request', 202, undefined, { email });
    return call('/auth/otp/verify', status, undefined, { email, code: p.mailbox.read(email).at(-1)!.code });
  }
  try {
    globalThis.fetch = p.trustedFetch;
    const region = 'XZ';
    const name = 'Review ' + randomUUID().slice(0, 8);
    const target = await p.nativeLogin(undefined, { region, displayName: name });
    const { userId, email } = target.identity!;
    const second = await login(email, 200);
    const outside = await p.nativeLogin();
    const entries: object[] = [];
    async function provision(domains: string[], global = false) {
      const session = await p.nativeLogin(undefined, { region: global ? 'IN' : region });
      const secret = new Secret({ size: 20 });
      const grants = domains.map(domain => global ? { domain, type: 'global' } : { domain, type: 'region', id: region });
      entries.push({ accountId: session.identity!.userId, secret: secret.base32, grants });
      writeFileSync(p.adminGrantsFile, JSON.stringify(entries));
      const code = () => new TOTP({ secret }).generate();
      const elevate = async () => (await call('/auth/admin/session', 200, await session.access(), { code: code() })).accessToken as string;
      return { ...session.identity!, code, elevate };
    }
    const reader = await provision(['users.read']);
    const read = await reader.elevate();
    const moderator = await provision(['users.moderate']);
    const moderate = await moderator.elevate();
    const policy = await (await provision(['identity'], true)).elevate();
    const both = ['users.read', 'users.moderate'];
    const root = await provision(both, true);
    const global = await root.elevate();
    const ui = await provision(both);
    const member = await outside.access();
    globalThis.fetch = original;
    const change = (token: string, id: string, status: number, key = randomUUID(), action = 'suspend') =>
      call(users + '/' + id + '/moderation', status, token, { action, reason: 'Local acceptance' }, key);
    await call(users, 401);
    await call(users, 403, member);
    await call(users, 403, policy);
    await call(users, 403, moderate);
    await call(users + '?limit=101', 400, read);
    await call(users + '?cursor=invalid', 400, read);
    await change(policy, userId, 403);
    await change(read, userId, 403);
    await change(moderate, outside.identity!.userId, 404);
    await change(moderate, root.userId, 404);
    await call(users, 200, global);
    await change(moderate, reader.userId, 403);
    await change(global, root.userId, 403);
    const expected = await p.identityPool.query('SELECT id FROM identity.accounts WHERE region=$1 ORDER BY id', [region]);
    let index = 0;
    let cursor: string | undefined;
    do {
      const page = await call(users + '?limit=1' + (cursor ? '&cursor=' + cursor : ''), 200, read);
      assert.equal(page.items.length, 1);
      assert.deepEqual(Object.keys(page.items[0]).sort(), ['displayName', 'id', 'status']);
      assert(page.items[0].id === expected.rows[index++]?.id);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(index, expected.rowCount);
    const key = randomUUID();
    const submit = () => change(moderate, userId, 200, key);
    const results = await Promise.all([submit(), submit()]);
    results.push(await submit());
    assert(results.every(value => value.id === userId && value.status === 'suspended'));
    await change(moderate, userId, 409, key, 'reinstate');
    const audit = await p.identityPool.query('SELECT * FROM identity.user_moderation_audit WHERE target_id=$1', [userId]);
    assert.equal(audit.rowCount, 1);
    const row = audit.rows[0];
    assert(row.actor_id === moderator.userId && row.created_at && row.reason === 'Local acceptance' && row.action === 'suspend');
    const revoked = await p.identityPool.query(
      'SELECT s.id FROM identity.sessions s JOIN identity.event_outbox o ON o.session_id=s.id WHERE s.account_id=$1 AND s.revoked_at IS NOT NULL', [userId]);
    assert.equal(revoked.rowCount, 2);
    const refresh = () => call('/auth/session/refresh', 401, undefined, { refreshToken: second.refreshToken });
    await refresh();
    await login(email, 403);
    await change(moderate, userId, 200, randomUUID(), 'reinstate');
    await refresh();
    assert((await login(email, 200)).accessToken);
    await change(global, reader.userId, 200);
    await call(users, 401, read);
    await change(global, reader.userId, 200, randomUUID(), 'reinstate');
    await call(users, 401, read);
    console.log('PASS APISIX scopes, pagination, retries, audit, revocation and fresh sign-in');

    await cooldown(ui.email);
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await page.goto('http://localhost:5174');
      await page.getByLabel('Email', { exact: true }).fill(ui.email);
      const sent = page.waitForResponse(r => r.url().endsWith('/auth/otp/request'));
      await button('Request email code').click();
      assert.equal((await sent).status(), 202);
      await page.getByLabel(/Email code for/).fill(p.mailbox.read(ui.email).at(-1)!.code);
      await button('Verify').click();
      await page.getByLabel('Authenticator code').fill(ui.code());
      await button('Verify').click();
      await button('Users').click();
      await button('Load users').click();
      await page.getByLabel('Search loaded users by display name').fill(name);
      const suspend = button('Suspend ' + name);
      while (!await suspend.count() && await button('More users').isVisible()) {
        const loaded = page.waitForResponse(r => r.url().includes('/admin/users?'));
        await button('More users').click();
        await loaded;
        await page.locator('button:enabled').filter({ hasText: 'Reload users' }).waitFor();
      }
      await suspend.click();
      await button('Cancel').click();
      for (const width of [320, 1360]) {
        await page.setViewportSize({ width, height: 800 });
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert(await page.locator('.admin-users caption').evaluate(el => el.clientWidth >= 150));
        await page.screenshot({
          path: '.tmp/admin-users/' + width + '.png', fullPage: true,
          mask: [page.locator('.admin-users__id')],
        });
      }
      for (const action of ['suspension', 'reinstatement']) {
        await (action === 'suspension' ? suspend : button('Reinstate ' + name)).click();
        await page.getByLabel('Reason for ' + action).fill('Local acceptance');
        await button('Confirm ' + action).click();
      }
      await suspend.waitFor();
      await button('Sign out').click();
      await page.getByLabel('Email', { exact: true }).waitFor();
      console.log('PASS Chrome MFA, search, cancel, suspend, reinstate, widths and sign-out');
    } finally { await browser.close(); }
  } finally {
    globalThis.fetch = original;
    writeFileSync(p.adminGrantsFile, file);
  }
}
