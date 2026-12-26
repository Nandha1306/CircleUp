import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import type { startLocalProviders } from '../../scripts/local/providers';
import { captureClientLayout, clientViewport } from './client-layout';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

/** Full local gateway, Identity, Groups RPC, Expenses DB and Chrome acceptance for APP-US-032. */
export async function verifyExpenseEditDelete(p: Providers, edge: string) {
  const owner = await p.nativeLogin();
  const creator = await p.nativeLogin();
  const other = await p.nativeLogin();

  const group = await p.api(owner, edge, '/v1/groups', 'POST', { name: 'Expense edit acceptance' });
  assert.equal(group.status, 201);
  const groupId = group.body.id as string;
  const base = '/v1/groups/' + groupId;

  for (const person of [creator, other]) {
    const invite = await p.api(owner, edge, base + '/invites', 'POST', {
      channel: 'email',
      email: person.identity!.email,
    });
    assert.equal(invite.status, 201);
    assert.equal(
      (await p.api(person, edge, '/v1/groups/invites/response', 'POST', { decision: 'accept' }, invite.body.link)).status,
      204,
    );
  }

  // Creator adds Lunch split equally between creator and other (1000 minor units).
  const created = await p.api(creator, edge, base + '/expenses', 'POST', {
    description: 'Lunch',
    payerId: creator.identity!.userId,
    totalMinor: '1000',
    split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
  });
  assert.equal(created.status, 201);
  const expenseId = created.body.id as string;
  assert.equal(created.body.actorId, creator.identity!.userId);
  assert.equal(created.body.locked, false);
  assert.equal(created.body.deletedAt, null);

  // Another non-owner member cannot edit or delete.
  const deniedEdit = await p.api(other, edge, base + '/expenses/' + expenseId, 'PUT', {
    description: 'Unauthorized edit',
    payerId: creator.identity!.userId,
    totalMinor: '1000',
    split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
  });
  assert.equal(deniedEdit.status, 403);
  assert.equal(deniedEdit.body.code, 'EXPENSE_ACCESS_DENIED');

  const deniedDelete = await p.api(other, edge, base + '/expenses/' + expenseId, 'DELETE');
  assert.equal(deniedDelete.status, 403);
  assert.equal(deniedDelete.body.code, 'EXPENSE_ACCESS_DENIED');

  // Circle owner can edit another member's unlocked expense.
  const ownerEdit = await p.api(owner, edge, base + '/expenses/' + expenseId, 'PUT', {
    description: 'Lunch owner checked',
    payerId: creator.identity!.userId,
    totalMinor: '1000',
    split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
  });
  assert.equal(ownerEdit.status, 200);
  assert.equal(ownerEdit.body.description, 'Lunch owner checked');

  // Verify the web UI edit (fixed shares), delete cancel/confirm, history, and balance exclusion.
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: clientViewport(1280, 900) });
    page.setDefaultTimeout(60000);
    await page.goto('http://localhost:5173');

    const email = creator.identity!.email;
    await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Request code', exact: true }).click();
    await page.getByText('Code requested.', { exact: false }).waitFor();
    await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
    await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();

    await page.getByRole('button', { name: 'My circles', exact: true }).click();
    await page.getByRole('button', { name: 'Open circle', exact: true }).first().click();
    await page.getByText('Lunch owner checked · INR 10.00 · Paid by You', { exact: true }).waitFor();

    // Edit with fixed shares: 7.00 for creator (You), 3.00 for other.
    await page.getByRole('button', { name: 'Edit · Lunch owner checked', exact: true }).click();
    const descriptionInput = page.getByLabel('Description', { exact: true }).first();
    await descriptionInput.fill('Dinner fixed');
    await page.getByLabel('You (INR)', { exact: true }).first().fill('7.00');
    const otherField = page.locator('label')
      .filter({ hasText: /\(INR\)$/ })
      .filter({ hasNotText: /^(Total|You) \(INR\)$/ })
      .locator('input')
      .first();
    await otherField.fill('3.00');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByText('Expense updated.', { exact: true }).waitFor();
    await page.getByText('Dinner fixed · INR 10.00 · Paid by You', { exact: true }).waitFor();

    // Delete confirmation cancel sends nothing.
    await page.getByRole('button', { name: 'Delete · Dinner fixed', exact: true }).click();
    await page.getByText('Delete this expense? It stays in history and is removed from balances.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Delete · Dinner fixed', exact: true }).waitFor();

    // Confirm soft delete: stays in history and leaves balances empty.
    await page.getByRole('button', { name: 'Delete · Dinner fixed', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
    await page.getByText('Expense deleted and kept in history.', { exact: true }).waitFor();
    await page.getByText('Dinner fixed · INR 10.00 · Paid by You · Deleted (kept in history)', { exact: true }).waitFor();
    await page.getByText('No balances yet.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Edit · Dinner fixed', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Delete · Dinner fixed', exact: true }).count(), 0);
    await captureClientLayout(page, 'app-us-032', 'deleted-history');

    // Create a second expense and record a pending settlement after it.
    const tickets = await p.api(creator, edge, base + '/expenses', 'POST', {
      description: 'Tickets',
      payerId: creator.identity!.userId,
      totalMinor: '1000',
      split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
    });
    assert.equal(tickets.status, 201);
    const pendingSettlement = await p.api(other, edge, base + '/settlements', 'POST', {
      toUserId: creator.identity!.userId,
      amountMinor: '200',
    });
    assert.equal(pendingSettlement.status, 201);

    // Locked after pending settlement.
    assert.equal((await p.api(creator, edge, base + '/expenses/' + tickets.body.id, 'PUT', {
      description: 'Tickets edit',
      payerId: creator.identity!.userId,
      totalMinor: '1000',
      split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
    })).status, 409);
    assert.equal((await p.api(creator, edge, base + '/expenses/' + tickets.body.id, 'DELETE')).status, 409);

    await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
    await page.getByText('Tickets · INR 10.00 · Paid by You · Locked (settlement exists)', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Edit · Tickets', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Delete · Tickets', exact: true }).count(), 0);
    await captureClientLayout(page, 'app-us-032', 'locked-expense');

    // Confirm settlement: still locked.
    assert.equal(
      (await p.api(creator, edge, base + '/settlements/' + pendingSettlement.body.id + '/confirm', 'POST')).status,
      200,
    );
    assert.equal((await p.api(owner, edge, base + '/expenses/' + tickets.body.id, 'DELETE')).status, 409);

    // A newer expense created after the settlement remains unlocked and deletable by the owner.
    const coffee = await p.api(creator, edge, base + '/expenses', 'POST', {
      description: 'Coffee',
      payerId: creator.identity!.userId,
      totalMinor: '400',
      split: { mode: 'equal', userIds: [creator.identity!.userId, other.identity!.userId] },
    });
    assert.equal(coffee.status, 201);
    assert.equal(coffee.body.locked, false);
    assert.equal((await p.api(owner, edge, base + '/expenses/' + coffee.body.id, 'DELETE')).status, 200);
  } finally {
    await browser.close();
  }

  console.log('APP-US-032 GATEWAY ACCEPTANCE PASS: creator/owner permissions, member denial, fixed-share edit, delete confirmation, deleted history, balance exclusion, and locking after pending/confirmed settlement.');
}
