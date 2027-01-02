import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { Pool } from 'pg';
import { chromium, type Browser } from 'playwright-core';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;
type Session = Awaited<ReturnType<Providers['nativeLogin']>>;

/** Verify narrow guardian access and creditor confirmation using actual local services. */
export async function verifyParentPayments(p: Providers, edge: string, expenses: Pool) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input).startsWith('http:')
    ? originalFetch(input, init) : p.trustedFetch(input, init);
  let browser: Browser | undefined;
  try {
    // QT is a reserved synthetic region used by existing guardian acceptance fixtures.
    await p.identityPool.query(`INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
      VALUES('region','QT',1,13,90) ON CONFLICT DO NOTHING`);
    await p.groups.query(`INSERT INTO group_scoped_policy(scope,revision,settings)
      VALUES('region:QT',nextval('group_policy_revision_seq'),
      '{"groupMin":3,"groupMax":20,"joinAgeMin":13,"joinAgeMax":120}') ON CONFLICT DO NOTHING`);
    const creditor = await p.nativeLogin(undefined, { displayName: 'Creditor acceptance' });
    const peer = await p.nativeLogin(undefined, { displayName: 'Peer acceptance' });
    const parent = await p.nativeLogin(undefined, { displayName: 'Parent Alpha' });
    const secondParent = await p.nativeLogin(undefined, { displayName: 'Parent Beta' });
    const outsider = await p.nativeLogin();
    const child = await p.nativeLogin(undefined, {
      displayName: 'Student acceptance', region: 'QT',
      dateOfBirth: `${new Date().getUTCFullYear() - 15}-01-01`,
    });
    assert.equal(child.waitingForParent, true);
    const childId = child.waitingIdentity!.userId;
    const creditorId = creditor.identity!.userId;
    const parentId = parent.identity!.userId;

    async function identity(session: Session, path: string, method: string, body?: object) {
      const response = await p.trustedFetch(edge + '/v1/auth/' + path, {
        method, headers: {
          Authorization: 'Bearer ' + await session.guardianAccess(), 'X-CircleUp-Client': 'mobile',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        }, body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: response.status === 204 ? undefined : await response.json() };
    }

    const links: { parent: Session; id: string }[] = [];
    for (const adult of [parent, secondParent]) {
      const link = await identity(child, 'guardian-links', 'POST', { email: adult.identity!.email });
      assert.equal(link.status, 201);
      assert.equal((await identity(adult, 'guardian-links/' + link.body.id + '/decision',
        'POST', { decision: 'accept', consentVersion: 'v1' })).status, 204);
      links.push({ parent: adult, id: link.body.id });
      if (child.waitingForParent) await child.refresh();
    }
    assert.equal(child.identity!.userId, childId);
    const name = 'Parent payment ' + randomUUID().slice(0, 8);
    const circle = await p.api(creditor, edge, '/v1/groups', 'POST', { name });
    assert.equal(circle.status, 201);
    const groupId = circle.body.id as string;
    const base = '/v1/groups/' + groupId;
    // Scope only this fixture circle to the reserved teen-enabled policy.
    await p.groups.query('UPDATE groups SET region=$1 WHERE id=$2', ['QT', groupId]);
    for (const member of [peer, child]) {
      const invite = await p.api(creditor, edge, base + '/invites', 'POST', {
        channel: 'email', email: member.identity!.email,
      });
      assert.equal(invite.status, 201);
      const joined = await p.api(member, edge, '/v1/groups/invites/response', 'POST',
        { decision: 'accept' }, invite.body.link);
      if (member === child) {
        assert.equal(joined.status, 202);
        const approvals = await p.api(parent, edge, '/v1/groups/join-approvals');
        const approval = approvals.body.items.find((item: { child?: { id: string } }) => item.child?.id === childId);
        assert.ok(approval);
        assert.equal((await p.api(parent, edge, '/v1/groups/join-approvals/' + approval.id,
          'POST', { decision: 'accept' })).status, 204);
      } else assert.equal(joined.status, 204);
    }
    assert.equal((await p.api(parent, edge, base + '/expenses')).status, 403);
    const createdExpense = await p.api(creditor, edge, base + '/expenses', 'POST', {
      description: 'Student trip', payerId: creditorId, totalMinor: '1000',
      split: { mode: 'fixed', shares: [{ userId: childId, amountMinor: '1000' }] },
    });
    assert.equal(createdExpense.status, 201);
    const context = await p.api(child, edge, base + '/parent-payment-context');
    assert.equal(context.status, 200);
    assert.ok(context.body.parents.some((item: { id: string }) => item.id === parentId));
    const path = base + '/parent-payment-requests';
    const input = { parentId, toUserId: creditorId, amountMinor: '200' };
    assert.equal((await p.api(outsider, edge, path, 'POST', input)).status, 403);
    assert.equal((await p.api(child, edge, path, 'POST', { ...input, amountMinor: '9999' })).status, 409);
    const key = randomUUID();
    const request = await p.api(child, edge, path, 'POST', input, undefined, key);
    assert.equal(request.status, 201);
    assert.equal((await p.api(child, edge, path, 'POST', input, undefined, key)).body.id, request.body.id);
    assert.equal((await p.api(child, edge, path, 'POST', { ...input, amountMinor: '201' }, undefined, key)).status, 409);
    const before = (await p.api(creditor, edge, base + '/balances')).body;
    const decisionPath = '/v1/parent-payment-requests/' + request.body.id + '/decision';
    assert.ok([403, 404].includes((await p.api(secondParent, edge, decisionPath, 'POST', { decision: 'approve' })).status));
    assert.ok([403, 404].includes((await p.api(outsider, edge, decisionPath, 'POST', { decision: 'approve' })).status));
    const decisionKey = randomUUID();
    const approved = await Promise.all([0, 1].map(() =>
      p.api(parent, edge, decisionPath, 'POST', { decision: 'approve' }, undefined, decisionKey)));
    assert.ok(approved.every(result => result.status === 200));
    assert.equal(approved[0].body.settlementId, approved[1].body.settlementId);
    const settlementId = approved[0].body.settlementId as string;
    assert.ok(settlementId);
    assert.deepEqual((await p.api(creditor, edge, base + '/balances')).body, before);
    assert.equal((await expenses.query('SELECT 1 FROM expense_settlements WHERE group_id=$1', [groupId])).rowCount, 1);
    assert.equal((await p.api(parent, edge, base + '/settlements/' + settlementId + '/confirm', 'POST')).status, 403);
    assert.equal((await p.api(creditor, edge, base + '/settlements/' + settlementId + '/confirm', 'POST')).status, 200);
    assert.equal((await p.api(creditor, edge, base + '/balances')).body.balances
      .find((balance: { userId: string }) => balance.userId === childId).netMinor, '-800');

    const declined = await p.api(child, edge, path, 'POST', { ...input, amountMinor: '100' });
    assert.equal(declined.status, 201);
    assert.equal((await p.api(parent, edge, '/v1/parent-payment-requests/' + declined.body.id + '/decision',
      'POST', { decision: 'decline' })).status, 200);
    assert.equal((await expenses.query('SELECT 1 FROM expense_settlements WHERE group_id=$1', [groupId])).rowCount, 1);
    const withdrawn = await p.api(child, edge, path, 'POST', {
      ...input, parentId: secondParent.identity!.userId, amountMinor: '100',
    });
    assert.equal(withdrawn.status, 201);
    assert.equal((await identity(secondParent, 'guardian-links/' + links[1].id, 'DELETE')).status, 204);
    assert.ok([403, 404].includes((await p.api(secondParent, edge,
      '/v1/parent-payment-requests/' + withdrawn.body.id + '/decision', 'POST', { decision: 'approve' })).status));

    browser = await chromium.launch({ channel: 'chrome', headless: true });
    async function webLogin(session: Session) {
      const context = await browser!.newContext({ viewport: clientViewport(1100, 900) });
      const page = await context.newPage();
      page.setDefaultTimeout(60000);
      await page.goto('http://localhost:5173');
      const email = session.identity!.email;
      await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Send code', exact: true }).click();
      await page.getByText('Code requested.', { exact: false }).waitFor();
      await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      return page;
    }
    const studentPage = await webLogin(child);
    await studentPage.getByRole('button', { name: 'My circles', exact: true }).click();
    await studentPage.getByRole('article').filter({
      has: studentPage.getByRole('heading', { name, exact: true }),
    }).getByRole('button', { name: 'Open circle', exact: true }).click();
    await studentPage.getByRole('button', { name: 'Ask a parent to pay', exact: true }).click();
    await studentPage.getByRole('button', { name: /^Request payment to / }).click();
    await studentPage.getByRole('button', { name: 'Choose parent · Parent Alpha', exact: true }).click();
    await studentPage.getByLabel('Parent payment amount (INR)', { exact: true }).fill('1.00');
    const sent = studentPage.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'POST');
    await studentPage.getByRole('button', { name: 'Send parent payment request', exact: true }).click();
    assert.equal((await sent).status(), 201);
    const browserRequest = await (await sent).json();
    await studentPage.getByText('Parent payment request sent.', { exact: true }).waitFor();
    await captureClientLayout(studentPage, 'app-us-033', 'student-request');
    mkdirSync('.tmp/parent-payment-evidence', { recursive: true });
    await studentPage.screenshot({ path: '.tmp/parent-payment-evidence/student-request.png' });
    const parentPage = await webLogin(parent);
    await parentPage.getByRole('button', { name: 'Family', exact: true }).click();
    await parentPage.getByRole('button', { name: 'Refresh payment requests', exact: true }).click();
    const approvedResponse = parentPage.waitForResponse(response =>
      response.url().endsWith('/parent-payment-requests/' + browserRequest.id + '/decision'));
    await parentPage.getByRole('button', { name: 'Approve payment request', exact: true }).click();
    assert.equal((await approvedResponse).status(), 200);
    await parentPage.getByText('Payment recorded as pending. The person owed must confirm receipt.', { exact: true }).waitFor();
    await parentPage.getByText('Student acceptance · INR 1.00 · approved', { exact: true }).waitFor();
    await captureClientLayout(parentPage, 'app-us-033', 'approved-family');
    await parentPage.screenshot({ path: '.tmp/parent-payment-evidence/parent-pending.png' });
    const finalPayments = await p.api(creditor, edge, base + '/settlements');
    assert.equal(finalPayments.body.items.filter((payment: { status: string }) => payment.status === 'pending').length, 1);
    assert.equal((await p.api(creditor, edge, base + '/balances')).body.balances
      .find((balance: { userId: string }) => balance.userId === childId).netMinor, '-800');
    console.log('APP-US-033 GATEWAY ACCEPTANCE PASS: real teen/parent links, nonmember parent approval, target-parent authorization, decline/withdrawal, idempotent pending settlement, creditor-only confirmation and rendered student/Family flows. Physical phone acceptance pending.');
  } finally {
    globalThis.fetch = originalFetch;
    await browser?.close();
  }
}
