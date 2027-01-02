import { expect } from 'vitest';
import type { Page } from 'playwright-core';

/** Drive the redesigned forms against actual Events/Expenses services and read back through another member. */
export async function verifyRedesignBusinessBrowser(
  page: Page,
  groupId: string,
  asMember: (path: string, method?: string, body?: object) => Promise<Response>,
  ownerId: string,
  friendId: string,
) {
  const base = '/' + groupId;
  await page.getByRole('tab', { name: 'Polls', exact: true }).click();
  await page.getByRole('button', { name: 'New poll', exact: true }).click();
  const pollForm = page.getByRole('dialog', { name: 'New poll', exact: true });
  await pollForm.getByLabel('Question', { exact: true }).fill('Connected redesign lunch choice?');
  await pollForm.getByLabel('Option 1', { exact: true }).fill('Garden');
  await pollForm.getByLabel('Option 2', { exact: true }).fill('Cafe');
  await pollForm.getByLabel('Closing date', { exact: true }).fill(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  await pollForm.getByLabel('Closing time', { exact: true }).fill('17:30');
  const pollResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(base + '/polls'));
  await pollForm.getByRole('button', { name: 'Create poll', exact: true }).click();
  const pollCreated = await pollResponse;
  expect(pollCreated.status()).toBe(201);
  const pollId = (await pollCreated.json()).id;
  await page.getByRole('button', { name: 'Vote for Garden', exact: true }).click();
  await expect.poll(async () => (await (await asMember(base + '/polls/' + pollId)).json()).totalVotes).toBe(1);
  await page.getByRole('button', { name: 'Close poll', exact: true }).click();
  await page.getByRole('dialog', { name: 'Close this poll permanently?' }).getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await (await asMember(base + '/polls/' + pollId)).json()).state).toBe('open');
  await page.getByRole('button', { name: 'Close poll', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm close', exact: true }).click();
  await expect.poll(async () => (await (await asMember(base + '/polls/' + pollId)).json()).state).toBe('closed');
  await page.getByRole('button', { name: 'Back to polls', exact: true }).click();
  await page.getByRole('tab', { name: 'Events', exact: true }).click();
  await page.getByRole('button', { name: 'New event', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New event', exact: true });
  await create.getByLabel('Event title', { exact: true }).fill('Connected redesign walk');
  await create.getByLabel('Place', { exact: true }).fill('Local fixture riverside');
  await create.getByLabel('Date', { exact: true }).fill(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  await create.getByLabel('Start time', { exact: true }).fill('17:30');
  const eventResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(base + '/events'));
  await create.getByRole('button', { name: 'Create event', exact: true }).click();
  const created = await eventResponse;
  expect(created.status()).toBe(201);
  const eventId = (await created.json()).id;
  await create.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'RSVP Yes', exact: true }).click();
  await expect.poll(async () => (await (await asMember(base + '/events/' + eventId)).json()).rsvpCounts.yes).toBe(1);
  await page.getByRole('button', { name: 'Edit event', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit event', exact: true });
  await edit.getByLabel('Event title', { exact: true }).fill('Connected redesign evening walk');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await edit.waitFor({ state: 'detached' });
  expect((await (await asMember(base + '/events/' + eventId)).json()).details.title).toBe('Connected redesign evening walk');
  await page.getByRole('button', { name: 'Cancel event', exact: true }).click();
  await page.keyboard.press('Escape');
  expect((await (await asMember(base + '/events/' + eventId)).json()).cancelledAt).toBeUndefined();
  await page.getByRole('button', { name: 'Cancel event', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel the event', exact: true }).click();
  await page.getByText('Cancelled', { exact: true }).waitFor();
  expect((await (await asMember(base + '/events/' + eventId)).json()).cancelledAt).toBeTruthy();

  await page.getByRole('tab', { name: 'Money', exact: true }).click();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add expense', exact: true });
  await add.getByLabel('Description', { exact: true }).fill('Connected redesign lunch');
  await add.getByLabel('Total (INR)', { exact: true }).fill('18.00');
  const expenseResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(base + '/expenses'));
  await add.getByRole('button', { name: 'Save expense', exact: true }).click();
  const expense = await expenseResponse;
  expect(expense.status()).toBe(201);
  const expenseId = (await expense.json()).id;
  await add.getByRole('button', { name: 'Back to money', exact: true }).click();
  await page.getByRole('button', { name: 'View · Connected redesign lunch', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const detail = page.getByRole('dialog');
  await detail.getByLabel('Description', { exact: true }).fill('Connected redesign dinner');
  await detail.getByLabel('Total (INR)', { exact: true }).fill('20.00');
  await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByRole('heading', { name: 'Connected redesign dinner', exact: true }).waitFor();
  const readExpenses = async () => (await (await asMember(base + '/expenses')).json()).items as { id: string; totalMinor: string; deletedAt: string | null }[];
  expect((await readExpenses()).find(item => item.id === expenseId)?.totalMinor).toBe('2000');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Keep it', exact: true }).click();
  expect((await readExpenses()).find(item => item.id === expenseId)?.deletedAt).toBeNull();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('This expense was deleted', { exact: true }).waitFor();
  expect((await readExpenses()).find(item => item.id === expenseId)?.deletedAt).toBeTruthy();
  await page.screenshot({ path: '.tmp/release-connected-business.png', fullPage: true });
  await page.getByRole('button', { name: 'Close expense', exact: true }).click();

  const debt = await asMember(base + '/expenses', 'POST', {
    description: 'Connected recipient expense', payerId: friendId, totalMinor: '2000',
    split: { mode: 'equal', userIds: [ownerId, friendId] },
  });
  expect(debt.status).toBe(201);
  await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
  const settle = page.getByRole('button', { name: /^Mark settled · / });
  await settle.click();
  const confirmation = page.getByRole('dialog', { name: 'Confirm settlement', exact: true });
  await confirmation.waitFor();
  await page.keyboard.press('Escape');
  const settlements = async () => (await (await asMember(base + '/settlements')).json()).items as { id: string; status: string; fromUserId: string; toUserId: string }[];
  expect(await settlements()).toHaveLength(0);
  await settle.click();
  await confirmation.getByRole('button', { name: 'Not yet', exact: true }).click();
  expect(await settlements()).toHaveLength(0);
  await settle.click();
  let release!: () => void;
  let intercepted!: () => void;
  const held = new Promise<void>(resolve => { intercepted = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const pattern = '**/v1/groups/' + groupId + '/settlements';
  await page.route(pattern, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    intercepted();
    await resume;
    await route.continue();
  });
  await confirmation.getByRole('button', { name: 'Yes, mark settled', exact: true }).click();
  try {
    await held;
    await page.keyboard.press('Escape');
    await confirmation.waitFor();
    expect(await settlements()).toHaveLength(0);
  } finally {
    release();
  }
  await expect.poll(async () => (await settlements()).find(item => item.status === 'pending')).toMatchObject({ fromUserId: ownerId, toUserId: friendId });
  await page.unroute(pattern);
  const [pending] = await settlements();
  expect(pending.status).toBe('pending');
  expect((await asMember(base + '/settlements/' + pending.id + '/confirm', 'POST')).status).toBe(200);
  expect((await settlements())[0].status).toBe('confirmed');

  const receivedExpense = await asMember(base + '/expenses', 'POST', {
    description: 'Connected receipt review', payerId: ownerId, totalMinor: '1200',
    split: { mode: 'equal', userIds: [ownerId, friendId] },
  });
  expect(receivedExpense.status).toBe(201);
  expect((await asMember(base + '/settlements', 'POST', { toUserId: ownerId, amountMinor: '600' })).status).toBe(201);
  await page.getByRole('button', { name: 'Refresh expenses', exact: true }).click();
  await page.getByRole('button', { name: 'Review payment', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review payment', exact: true });
  await review.waitFor();
  await page.keyboard.press('Escape');
  await review.waitFor({ state: 'detached' });
  expect((await settlements()).some(item => item.status === 'pending')).toBe(true);
  await page.getByRole('button', { name: 'Review payment', exact: true }).click();
  await review.getByRole('button', { name: 'Yes, I got it', exact: true }).click();
  await review.waitFor({ state: 'detached' });
  expect((await settlements()).every(item => item.status === 'confirmed')).toBe(true);
  await page.getByRole('button', { name: 'Parent payment requests', exact: true }).click();
  const parentPanel = page.getByRole('dialog', { name: 'Parent payment requests', exact: true });
  await parentPanel.waitFor();
  await parentPanel.getByRole('button', { name: 'Close parent payment requests', exact: true }).click();
}
