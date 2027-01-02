import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import type { Pool } from 'pg';
import { TeacherService } from '../../services/identity/src/teachers';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

/** Use actual Identity, Groups RPC, Expenses, the gateway and the rendered Classes screen. */
export async function verifyTeacherSplits(p: Providers, edge: string, expenses: Pool) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? originalFetch(input, init) : p.trustedFetch(input, init);
  let browser: Browser | undefined;

  try {
    const teacher = await p.nativeLogin(undefined, { displayName: 'Teacher acceptance' });
    const first = await p.nativeLogin(undefined, { displayName: 'Student Alpha' });
    const second = await p.nativeLogin(undefined, { displayName: 'Student Beta' });
    const pending = await p.nativeLogin(undefined, { displayName: 'Student Gamma' });
    const outsider = await p.nativeLogin();
    const teacherId = teacher.identity!.userId;
    const firstId = first.identity!.userId;
    const secondId = second.identity!.userId;
    const teachers = new TeacherService(p.identityPool);
    // Provision only these synthetic accounts through Identity's own service boundary.
    await teachers.set(teacherId, teacher.identity!.email, true, randomUUID());
    const name = 'Teacher splits ' + randomUUID().slice(0, 8);
    const roster = await p.api(teacher, edge, '/v1/groups/roster', 'POST', {
      name, roster: [first, second, pending].map(person => person.identity!.email).join('\n'),
    });
    assert.equal(roster.status, 201);
    const groupId = roster.body.group.id as string;
    const base = '/v1/groups/' + groupId;
    for (const student of [first, second]) {
      const invite = roster.body.invitations.find((item: { email: string }) => item.email === student.identity!.email);
      assert.ok(invite);
      assert.equal((await p.api(student, edge, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.link)).status, 204);
    }
    const contextPath = base + '/teacher-splits/context';
    const path = base + '/teacher-splits';
    const context = await p.api(teacher, edge, contextPath);
    assert.equal(context.status, 200);
    assert.deepEqual(context.body.students.map((student: { userId: string }) => student.userId).sort(),
      [firstId, secondId].sort());
    assert.equal(context.body.currency, 'INR');
    const input = { description: 'Class trip', payerId: teacherId, totalMinor: '1001',
      split: { mode: 'equal', userIds: [firstId, secondId] } };
    assert.equal((await p.api(first, edge, path, 'POST', input)).status, 403);
    assert.equal((await p.api(outsider, edge, path, 'POST', input)).status, 403);
    const anonymous = await p.trustedFetch(edge + contextPath);
    assert.equal(anonymous.status, 401);
    const pendingResult = await p.api(teacher, edge, path, 'POST', {
      ...input, split: { mode: 'equal', userIds: [pending.identity!.userId] },
    });
    assert.ok([400, 403].includes(pendingResult.status));
    assert.equal((await p.api(teacher, edge, path, 'POST', {
      ...input, split: { mode: 'percent', shares: [{ userId: firstId, basisPoints: 10000 }] },
    })).status, 400);
    const key = randomUUID();
    const equal = await Promise.all([0, 1].map(() =>
      p.api(teacher, edge, path, 'POST', input, undefined, key)));
    assert.ok(equal.every(result => result.status === 201));
    assert.equal(equal[0].body.id, equal[1].body.id);
    const amounts = equal[0].body.shares.map((share: { amountMinor: string }) => BigInt(share.amountMinor));
    assert.equal(amounts.reduce((sum: bigint, amount: bigint) => sum + amount, 0n), 1001n);
    assert.deepEqual(amounts.map(String).sort(), ['500', '501']);
    assert.equal((await p.api(teacher, edge, path, 'POST',
      { ...input, description: 'Changed retry' }, undefined, key)).status, 409);
    const fixed = await p.api(teacher, edge, path, 'POST', {
      ...input, description: 'Class tickets', split: { mode: 'fixed', shares: [
        { userId: firstId, amountMinor: '700' }, { userId: secondId, amountMinor: '301' },
      ] },
    });
    assert.equal(fixed.status, 201);
    assert.equal((await expenses.query('SELECT 1 FROM expenses WHERE group_id=$1', [groupId])).rowCount, 2);
    const ordinary = await p.api(teacher, edge, '/v1/groups', 'POST', { name: 'Ordinary teacher circle' });
    assert.equal(ordinary.status, 201);
    for (const student of [first, second]) {
      const invite = await p.api(teacher, edge, '/v1/groups/' + ordinary.body.id + '/invites',
        'POST', { channel: 'email', email: student.identity!.email });
      assert.equal((await p.api(student, edge, '/v1/groups/invites/response',
        'POST', { decision: 'accept' }, invite.body.link)).status, 204);
    }
    assert.equal((await p.api(teacher, edge, '/v1/groups/' + ordinary.body.id + '/teacher-splits/context')).status, 403);
    await teachers.set(teacherId, teacher.identity!.email, false, randomUUID());
    assert.equal((await p.api(teacher, edge, path, 'POST', input, undefined, key)).status, 403);
    await teachers.set(teacherId, teacher.identity!.email, true, randomUUID());

    browser = await chromium.launch({ channel: 'chrome', headless: true });
    async function webLogin(email: string) {
      const context = await browser!.newContext({ viewport: clientViewport(1100, 900) });
      const page = await context.newPage();
      page.setDefaultTimeout(60000);
      await page.goto('http://localhost:5173');
      await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Request code', exact: true }).click();
      await page.getByText('Code requested.', { exact: false }).waitFor();
      await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
      await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
      return page;
    }
    const page = await webLogin(teacher.identity!.email);
    await page.getByRole('button', { name: 'Classes', exact: true }).click();
    await page.getByRole('button', { name: 'Split class cost', exact: true }).click();
    await page.getByLabel('Class cost description', { exact: true }).fill('Browser class split');
    await page.getByLabel('Class total (INR)', { exact: true }).fill('4.01');
    await page.getByRole('button', { name: 'Include · Student Alpha', exact: true }).click();
    await page.getByRole('button', { name: 'Include · Student Beta', exact: true }).click();
    const browserKeys: string[] = [];
    await page.route('**' + path, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      browserKeys.push(route.request().headers()['idempotency-key']);
      if (browserKeys.length === 1) {
        const response = await route.fetch();
        assert.equal(response.status(), 201);
        // Simulate a lost success response after the real transaction commits.
        return route.fulfill({ status: 408, contentType: 'application/json', body: '{}' });
      }
      await route.continue();
    });
    const timedOut = page.waitForResponse(response => response.url().endsWith(path) && response.status() === 408);
    await page.getByRole('button', { name: 'Ask for payment', exact: true }).click();
    await timedOut;
    await page.getByText('The result is uncertain.', { exact: false }).waitFor();
    const saved = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Ask for payment', exact: true }).click();
    assert.equal((await saved).status(), 201);
    assert.ok(browserKeys[0]);
    assert.deepEqual(browserKeys, [browserKeys[0], browserKeys[0]]);
    await page.getByText('Teacher split saved.', { exact: true }).waitFor();
    await captureClientLayout(page, 'app-us-034', 'class-split-saved');
    mkdirSync('.tmp/teacher-splits-evidence', { recursive: true });
    await page.screenshot({ path: '.tmp/teacher-splits-evidence/class-split-saved.png', fullPage: true });
    assert.equal((await expenses.query('SELECT 1 FROM expenses WHERE group_id=$1', [groupId])).rowCount, 3);

    // Being an active teacher member is sufficient even when someone else owns the class.
    await teachers.set(teacherId, second.identity!.email, true, randomUUID());
    assert.equal((await p.api(second, edge, '/v1/groups/classes')).body.items.length, 0);
    const memberPage = await webLogin(second.identity!.email);
    await memberPage.getByRole('button', { name: 'My circles', exact: true }).click();
    await memberPage.getByRole('article').filter({
      has: memberPage.getByRole('heading', { name, exact: true }),
    }).getByRole('button', { name: 'Open circle', exact: true }).click();
    await memberPage.getByRole('button', { name: 'Split class cost', exact: true }).click();
    await memberPage.getByLabel('Class cost description', { exact: true }).fill('Teacher member split');
    await memberPage.getByLabel('Class total (INR)', { exact: true }).fill('1.00');
    await memberPage.getByRole('button', { name: 'Include · Student Alpha', exact: true }).click();
    await memberPage.getByRole('button', { name: 'Ask for payment', exact: true }).click();
    await memberPage.getByText('Teacher split saved.', { exact: true }).waitFor();
    assert.equal((await expenses.query('SELECT 1 FROM expenses WHERE group_id=$1', [groupId])).rowCount, 4);
    const history = memberPage.getByText('Teacher member split · INR 1.00 · Paid by You', { exact: true });
    await history.waitFor();
    await history.scrollIntoViewIfNeeded();
    await captureClientLayout(memberPage, 'app-us-034', 'teacher-member-history');
    await memberPage.screenshot({ path: '.tmp/teacher-splits-evidence/teacher-member-saved.png' });
    console.log('APP-US-034 GATEWAY ACCEPTANCE PASS: trusted teacher/school/roster checks, equal/fixed splits, concurrency, revoked-teacher replay denial and rendered Classes plus teacher-member expense flows. Synthetic accounts. Physical phone acceptance pending.');
  } finally {
    globalThis.fetch = originalFetch;
    await browser?.close();
  }
}
