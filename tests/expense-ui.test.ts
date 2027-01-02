import { describe, expect, it, vi } from 'vitest';
import { createExpenseApi } from '../packages/expenses-ui/api';
import { ExpenseController } from '../packages/expenses-ui/controller';
import { draftFromExpense, expenseMemberName, OwnDebt, waitingMinor } from '../packages/expenses-ui/Expenses';
import { basisPoints, currencyMinor, expenseInput, formatCurrency, formatInputAmount } from '../packages/expenses-ui/form';
import { ExpenseRequestError, type ExpenseApi, type ExpenseInput, type ExpensePage } from '../packages/expenses-ui/model';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MemberSessionAccess } from '../packages/member-ui/session';

const members = [{ userId: 'a', role: 'owner' }, { userId: 'b', role: 'member' }];
const input: ExpenseInput = {
  description: 'Lunch', payerId: 'a', totalMinor: '1001', split: { mode: 'equal', userIds: ['a', 'b'] },
};
const expense = {
  id: 'e', description: 'Lunch', payerId: 'a', totalMinor: '1001', currency: 'GBP',
  shares: [], createdAt: '2026-01-01T00:00:00Z',
};
const settlement = { id: 's', fromUserId: 'a', toUserId: 'b', amountMinor: '100', status: 'pending' as const };

function setup() {
  const api = {
    remind: vi.fn<ExpenseApi['remind']>(async () => ({ id: 'r', recipientId: 'b', createdAt: '', nextAllowedAt: '' })),
    balances: vi.fn(async () => ({ currency: 'GBP', balances: [], suggestedPayments: [] })),
    list: vi.fn<ExpenseApi['list']>(async (): Promise<ExpensePage> => ({ items: [expense] })),
    settlements: vi.fn(async () => ({ items: [settlement] })),
    create: vi.fn(async () => expense),
    edit: vi.fn(async () => expense),
    remove: vi.fn(async () => ({ ...expense, deletedAt: '2026-01-02T00:00:00Z' })),
    settle: vi.fn(async () => settlement),
    confirm: vi.fn(async () => ({ ...settlement, status: 'confirmed' as const })),
    received: vi.fn(async () => ({ ...settlement, status: 'confirmed' as const })),
    cancel: vi.fn(async () => undefined),
    reject: vi.fn(async () => undefined),
  } satisfies ExpenseApi;
  let key = 0;
  return { api, controller: new ExpenseController(api, () => 'key-' + ++key) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('expense amounts and splits', () => {
  it('reopens the saved split type and keeps old expenses fixed', () => {
    const saved = {
      ...expense,
      totalMinor: '1000',
      shares: [{ userId: 'a', amountMinor: '250' }, { userId: 'b', amountMinor: '750' }],
    };

    expect(draftFromExpense({
      ...saved,
      split: { mode: 'equal', userIds: ['a', 'b'] },
    }, members, 'GBP')).toMatchObject({
      mode: 'equal',
      participants: { a: { selected: true }, b: { selected: true } },
    });
    expect(draftFromExpense({
      ...saved,
      split: { mode: 'fixed', shares: saved.shares },
    }, members, 'GBP')).toMatchObject({
      mode: 'fixed',
      participants: { a: { selected: true, value: '2.50' }, b: { selected: true, value: '7.50' } },
    });
    expect(draftFromExpense({
      ...saved,
      split: { mode: 'percent', shares: [
        { userId: 'a', basisPoints: 2500 }, { userId: 'b', basisPoints: 7500 },
      ] },
    }, members, 'GBP')).toMatchObject({
      mode: 'percent',
      participants: { a: { selected: true, value: '25' }, b: { selected: true, value: '75' } },
    });
    expect(draftFromExpense(saved, members, 'GBP').mode).toBe('fixed');
    expect(expenseMemberName([...members, { userId: 'past-id', role: 'past' }], 'a', 'past-id'))
      .toBe('Past member (past)');
  });

  it('converts currency amounts exactly at the currency precision', () => {
    expect(currencyMinor('10.01', 'GBP')).toBe('1001');
    expect(currencyMinor('12', 'JPY')).toBe('12');
    expect(currencyMinor('1.005', 'KWD')).toBe('1005');
    expect(currencyMinor('9999999999999999.99', 'GBP')).toBe('999999999999999999');
    expect(currencyMinor('10.001', 'GBP')).toBeUndefined();
    expect(currencyMinor('1.0', 'JPY')).toBeUndefined();
    expect(currencyMinor('1e3', 'GBP')).toBeUndefined();
    expect(currencyMinor('0', 'GBP')).toBeUndefined();
    expect(formatCurrency('-1001', 'GBP')).toBe('GBP -10.01');
    expect(formatCurrency('1', 'KWD')).toBe('KWD 0.001');
    expect(formatCurrency('12', 'JPY')).toBe('JPY 12');
  });

  it('reads a keypad comma as the decimal mark but never a thousands separator', () => {
    expect(currencyMinor('1,5', 'GBP')).toBe('150');
    expect(currencyMinor(' 12,50 ', 'GBP')).toBe('1250');
    expect(currencyMinor('0,00', 'GBP', true)).toBe('0');
    expect(basisPoints('33,33')).toBe(3333);

    for (const value of ['1,000', '1,234.50', '1.234,50', '1,50,000', '1,', ',5', '012,5']) {
      expect(currencyMinor(value, 'GBP'), value).toBeUndefined();
      expect(basisPoints(value), value).toBeUndefined();
    }

    // Three digits after a comma read as thousands, even where the currency has three decimals.
    expect(currencyMinor('1,005', 'KWD')).toBeUndefined();
    expect(currencyMinor('12,50', 'JPY')).toBeUndefined();

    const draft = {
      description: 'Lunch', payerId: 'a', total: '10,01', mode: 'fixed' as const,
      participants: { a: { selected: true, value: '5,01' }, b: { selected: true, value: '5,00' } },
    };

    expect(expenseInput(draft, members, 'GBP')).toEqual(
      expenseInput({
        ...draft,
        total: '10.01',
        participants: { a: { selected: true, value: '5.01' }, b: { selected: true, value: '5.00' } },
      }, members, 'GBP'),
    );
    expect(expenseInput(draft, members, 'GBP')).toHaveProperty('input.totalMinor', '1001');
  });

  it('validates fixed amounts and percentages before creating a payload', () => {
    const draft = {
      description: ' Lunch ', payerId: 'a', total: '10.01', mode: 'fixed' as const,
      participants: { a: { selected: true, value: '5.01' }, b: { selected: true, value: '5.00' } },
    };
    expect(expenseInput(draft, members, 'GBP')).toEqual({ input: {
      description: 'Lunch', payerId: 'a', totalMinor: '1001',
      split: { mode: 'fixed', shares: [{ userId: 'a', amountMinor: '501' }, { userId: 'b', amountMinor: '500' }] },
    } });
    expect(expenseInput({ ...draft, total: '10.02' }, members, 'GBP')).toHaveProperty('error');
    const percent = { ...draft, mode: 'percent' as const,
      participants: { a: { selected: true, value: '33.33' }, b: { selected: true, value: '66.67' } } };
    expect(expenseInput(percent, members, 'GBP')).toMatchObject({
      input: { split: { mode: 'percent', shares: [{ userId: 'a', basisPoints: 3333 }, { userId: 'b', basisPoints: 6667 }] } },
    });
    expect(basisPoints('100.01')).toBeUndefined();
    expect(expenseInput({ ...draft, mode: 'equal' }, members, 'GBP')).toMatchObject({
      input: { split: { mode: 'equal', userIds: ['a', 'b'] } },
    });
  });
});

describe('expense controller', () => {
  it('ignores stale reads after disposal and after a newer refresh', async () => {
    const { api, controller } = setup();
    const old = deferred<ExpensePage>();
    api.list.mockImplementationOnce(() => old.promise);
    const first = controller.start();
    await controller.refresh();
    old.resolve({ items: [] });
    await first;
    expect(controller.getState().items).toEqual([expense]);
    const late = deferred<ExpensePage>();
    api.list.mockImplementationOnce(() => late.promise);
    const refresh = controller.refresh();
    controller.dispose();
    late.resolve({ items: [expense] });
    await refresh;
    expect(controller.getState().items).toEqual([]);
  });

  it('reuses the key after an ambiguous failure, blocks duplicate writes and refreshes on success', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.create.mockRejectedValueOnce(new ExpenseRequestError(503));
    expect(await controller.create(input)).toBe(false);
    const pending = deferred<typeof expense>();
    api.create.mockImplementationOnce(() => pending.promise);
    const retry = controller.create(input);
    expect(await controller.create(input)).toBe(false);
    pending.resolve(expense);
    expect(await retry).toBe(true);
    expect(api.create.mock.calls.map(call => (call as unknown[])[1])).toEqual(['key-1', 'key-1']);
    expect(api.balances).toHaveBeenCalledTimes(2);
    expect(controller.getState().notice).toBe('Expense saved.');
  });

  it('refreshes payment history after confirmation and reports refresh failures honestly', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.balances.mockRejectedValueOnce(new Error('offline'));
    expect(await controller.confirm('s')).toBe(true);
    expect(controller.getState().notice).toContain('Payment confirmed. Refresh failed.');
    expect(controller.getState().balances).toBeUndefined();
  });

  it('loads additional expense and payment pages', async () => {
    const { api, controller } = setup();
    api.list.mockResolvedValueOnce({ items: [expense], nextCursor: 'e2' })
      .mockResolvedValueOnce({ items: [{ ...expense, id: 'e2' }] });
    api.settlements.mockResolvedValueOnce({ items: [settlement], nextCursor: 's2' } as never)
      .mockResolvedValueOnce({ items: [{ ...settlement, id: 's2' }] });
    await controller.start();
    await Promise.all([controller.more(), controller.moreSettlements()]);
    expect(controller.getState().items).toHaveLength(2);
    expect(controller.getState().settlements).toHaveLength(2);
  });
});

describe('expense transport', () => {
  it('posts confirmation without a body and rejects responses after session replacement', async () => {
    const identity = { userId: 'a', sessionId: 'session', email: '', expiresAt: 0 };
    const session: MemberSessionAccess = { identity, access: async () => 'token' };
    const send = vi.fn(async () => new Response(JSON.stringify(settlement), { status: 200 }));
    const api = createExpenseApi({ origin: 'http://test/', groupId: 'g', session, fetch: send });
    const signal = new AbortController().signal;
    await api.confirm('s', 'key-1234567890123456', signal);
    const [url, options] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://test/v1/groups/g/settlements/s/confirm');
    expect(options.method).toBe('POST');
    expect(options.body).toBeUndefined();
    const response = deferred<Response>();
    send.mockImplementationOnce(() => response.promise);
    const request = api.balances(signal);
    await Promise.resolve();
    session.identity = undefined;
    response.resolve(new Response('{}', { status: 200 }));
    await expect(request).rejects.toMatchObject({ status: 401 });
  });

  it('sends departed-payment and close actions to their dedicated routes', async () => {
    const identity = { userId: 'a', sessionId: 'session', email: '', expiresAt: 0 };
    const session: MemberSessionAccess = { identity, access: async () => 'token' };
    const send = vi.fn(async () => new Response(JSON.stringify(settlement), { status: 201 }));
    const api = createExpenseApi({ origin: 'http://test/', groupId: 'g', session, fetch: send });
    const signal = new AbortController().signal;
    const input = { fromUserId: 'b', amountMinor: '100' };

    await api.received(input, 'received-key-000001', signal);
    expect((send.mock.calls[0] as unknown as [string])[0])
      .toBe('http://test/v1/groups/g/settlements/received');
    expect((send.mock.calls[0] as unknown as [string, RequestInit])[1].body)
      .toBe(JSON.stringify(input));

    send.mockResolvedValue(new Response(null, { status: 204 }));
    await api.cancel('s', 'cancel-key-00000001', signal);
    await api.reject('s', 'reject-key-00000001', signal);
    expect((send.mock.calls[1] as unknown as [string])[0])
      .toBe('http://test/v1/groups/g/settlements/s/cancel');
    expect((send.mock.calls[2] as unknown as [string])[0])
      .toBe('http://test/v1/groups/g/settlements/s/reject');
    expect((send.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBeUndefined();
  });
});

describe('expense validation boundaries', () => {
  const draft = {
    description: 'Lunch', payerId: 'a', total: '10.01', mode: 'equal' as const,
    participants: { a: { selected: true, value: '' } },
  };

  it('rejects unavailable people, empty selections, and invalid percentages', () => {
    expect(expenseInput({ ...draft, payerId: 'unknown' }, members, 'GBP')).toHaveProperty('error');
    expect(expenseInput({ ...draft, participants: { unknown: { selected: true, value: '' } } }, members, 'GBP'))
      .toHaveProperty('error');
    expect(expenseInput({ ...draft, participants: {} }, members, 'GBP')).toHaveProperty('error');
    expect(expenseInput({ ...draft, mode: 'percent', participants: { a: { selected: true, value: '99.999' } } },
      members, 'GBP')).toHaveProperty('error');
    expect(expenseInput({ ...draft, mode: 'percent', participants: { a: { selected: true, value: '99' } } },
      members, 'GBP')).toHaveProperty('error');
    expect(currencyMinor('10000000000000000.00', 'GBP')).toBeUndefined();
    expect(currencyMinor('0.0001', 'KWD')).toBeUndefined();
  });
});

describe('expense access and retry boundaries', () => {
  it('clears protected snapshots on denied pagination and ignores concurrent stale reads', async () => {
    const { api, controller } = setup();
    api.list.mockResolvedValueOnce({ items: [expense], nextCursor: 'next' });
    await controller.start();
    const late = deferred<ExpensePage>();
    api.list.mockImplementationOnce(() => late.promise);
    const refresh = controller.refresh();
    api.settlements.mockRejectedValueOnce(new ExpenseRequestError(403));
    await controller.refresh();
    late.resolve({ items: [expense] });
    await refresh;
    expect(controller.getState()).toMatchObject({
      balances: undefined, items: [], settlements: [], notice: 'You are no longer a member. You left this circle or the owner removed you.',
    });
  });

  it('clears protected data on denied pagination and writes', async () => {
    const { api, controller } = setup();
    api.list.mockResolvedValueOnce({ items: [expense], nextCursor: 'next' });
    await controller.start();
    api.list.mockRejectedValueOnce(new ExpenseRequestError(401));
    await controller.more();
    expect(controller.getState().items).toEqual([]);
    expect(controller.getState().notice).toContain('Sign in again');
    await controller.refresh();
    api.create.mockRejectedValueOnce(new ExpenseRequestError(403));
    await controller.create(input);
    expect(controller.getState().balances).toBeUndefined();
    expect(controller.getState().settlements).toEqual([]);
  });

  it('keeps a separate key for changed details after an uncertain result', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.create.mockRejectedValueOnce(new ExpenseRequestError(503));
    await controller.create(input);
    await controller.create({ ...input, description: 'Dinner' });
    await controller.create(input);
    expect(api.create.mock.calls.map(call => (call as unknown[])[1])).toEqual(['key-1', 'key-2', 'key-1']);
  });

  it('retains pages on transient pagination failure', async () => {
    const { api, controller } = setup();
    api.list.mockResolvedValueOnce({ items: [expense], nextCursor: 'next' });
    await controller.start();
    api.list.mockRejectedValueOnce(new ExpenseRequestError(503));
    await controller.more();
    expect(controller.getState()).toMatchObject({ items: [expense], nextCursor: 'next' });
    expect(controller.getState().notice).toContain("couldn't load more");
  });
});

describe('expense transport boundaries', () => {
  it('encodes cursors and sends bearer credentials with no caching', async () => {
    const session: MemberSessionAccess = {
      identity: { userId: 'a', sessionId: 's', email: '', expiresAt: 0 }, access: async () => 'token',
    };
    const send = vi.fn(async () => new Response('{"items":[]}', { status: 200 }));
    const api = createExpenseApi({ origin: '', groupId: 'g', session, fetch: send });
    await api.list('a+b/=', new AbortController().signal);
    const [url, options] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/v1/groups/g/expenses?cursor=a%2Bb%2F%3D');
    expect(options).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: 'Bearer token' } });
  });

  it('returns safe errors for non-JSON, failed and cancelled responses', async () => {
    const session: MemberSessionAccess = {
      identity: { userId: 'a', sessionId: 's', email: '', expiresAt: 0 }, access: async () => 'token',
    };
    const send = vi.fn(async () => new Response('private response', { status: 200 }));
    const api = createExpenseApi({ origin: '', groupId: 'g', session, fetch: send });
    const signal = new AbortController().signal;
    await expect(api.balances(signal)).rejects.toMatchObject({ status: 503, message: 'Expense request failed' });
    send.mockResolvedValueOnce(new Response('private response', { status: 403 }));
    await expect(api.balances(signal)).rejects.toMatchObject({ status: 403, message: 'Expense request failed' });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(api.balances(cancelled.signal)).rejects.toMatchObject({ status: 503 });
    expect(send).toHaveBeenCalledTimes(2);
  });
});

it('handles an expired session before sending a request', async () => {
  const session: MemberSessionAccess = {
    identity: { userId: 'a', sessionId: 's', email: '', expiresAt: 0 },
    access: async () => { throw Object.assign(new Error('private detail'), { status: 401 }); },
  };
  const send = vi.fn();
  const api = createExpenseApi({ origin: '', groupId: 'g', session, fetch: send });
  await expect(api.balances(new AbortController().signal))
    .rejects.toMatchObject({ status: 401, message: 'Expense request failed' });
  expect(send).not.toHaveBeenCalled();
});

it('ignores a page that arrives after a refresh', async () => {
  const { api, controller } = setup();
  api.list.mockResolvedValueOnce({ items: [expense], nextCursor: 'next' });
  await controller.start();
  const late = deferred<ExpensePage>();
  api.list.mockImplementationOnce(() => late.promise);
  const more = controller.more();
  await controller.refresh();
  late.resolve({ items: [{ ...expense, id: 'stale' }] });
  await more;
  expect(controller.getState().items).toEqual([expense]);
});

it('formats editable amounts and keeps screen state on edit/delete permission or lock errors', async () => {
  expect(formatInputAmount('1001', 'GBP')).toBe('10.01');
  expect(formatInputAmount('12', 'JPY')).toBe('12');

  const { api, controller } = setup();
  await controller.start();

  api.edit.mockRejectedValueOnce(new ExpenseRequestError(403, 'EXPENSE_ACCESS_DENIED'));
  expect(await controller.edit('e', input)).toBe(false);
  expect(controller.getState().items).toEqual([expense]);
  expect(controller.getState().notice).toContain('creator or circle owner');

  api.remove.mockRejectedValueOnce(new ExpenseRequestError(409, 'EXPENSE_LOCKED'));
  expect(await controller.remove('e')).toBe(false);
  expect(controller.getState().items).toEqual([expense]);
  expect(controller.getState().notice).toContain('locked');
  expect(api.balances).toHaveBeenCalledTimes(2);

  expect(await controller.remove('e')).toBe(true);
  expect(controller.getState().notice).toBe('Expense deleted and kept in history.');
});

it('sends PUT and DELETE with idempotency keys and reads problem error codes', async () => {
  const session: MemberSessionAccess = {
    identity: { userId: 'a', sessionId: 's', email: '', expiresAt: 0 }, access: async () => 'token',
  };
  const send = vi.fn(async () => new Response(JSON.stringify(expense), { status: 200 }));
  const api = createExpenseApi({ origin: '', groupId: 'g', session, fetch: send });
  const signal = new AbortController().signal;

  await api.edit('e', input, 'edit-key-00000001', signal);
  expect((send.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe('/v1/groups/g/expenses/e');
  expect((send.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ method: 'PUT' });

  send.mockResolvedValueOnce(
    new Response(JSON.stringify({ code: 'EXPENSE_LOCKED' }), { status: 409 }),
  );
  await expect(api.remove('e', 'del-key-000000001', signal)).rejects.toMatchObject({
    status: 409,
    code: 'EXPENSE_LOCKED',
  });
});

describe('payment reminder screen state', () => {
  it('keeps balances and reuses the key after an uncertain response', async () => {
    const { api, controller } = setup();
    await controller.start();
    const balances = controller.getState().balances;
    api.remind.mockRejectedValueOnce(new ExpenseRequestError(503));
    expect(await controller.remind('b')).toBe(false);
    expect(controller.getState().balances).toBe(balances);
    expect(controller.getState().notice).toContain("couldn't send the reminder");
    expect(await controller.remind('b')).toBe(true);
    expect(api.remind.mock.calls[0][1]).toBe(api.remind.mock.calls[1][1]);
    expect(controller.getState().notice).toBe('Payment reminder sent.');
  });

  it('keeps the ledger visible on cooldown and denial', async () => {
    const { api, controller } = setup();
    await controller.start();
    const balances = controller.getState().balances;
    api.remind.mockRejectedValueOnce(new ExpenseRequestError(429));
    expect(await controller.remind('b')).toBe(false);
    expect(controller.getState().notice).toContain('24 hours');
    api.remind.mockRejectedValueOnce(new ExpenseRequestError(403));
    expect(await controller.remind('b')).toBe(false);
    expect(controller.getState().balances).toBe(balances);
    expect(controller.getState().notice).toContain('rejected');
  });
});

it('keeps the message, older pages and data when the circle changes underneath', async () => {
  const { api } = setup();
  const controller = new ExpenseController(api, () => 'sync-key-000000001');
  const row = (name: string) => ({ ...expense, id: name });

  api.list.mockImplementation(async (cursor): Promise<ExpensePage> =>
    cursor ? { items: [row('old')] } : { items: [row('new')], nextCursor: 'page-2' });
  await controller.start();
  await controller.more();

  await controller.sync();
  expect(controller.getState().items.map(item => item.id)).toEqual(['new', 'old']);

  // The saver's own change comes back as a live update and must not erase the confirmation.
  await controller.create(input);
  await controller.sync();
  expect(controller.getState().notice).toBe('Expense saved.');
  await controller.more();

  // A failed background reload must not empty the screen.
  api.balances.mockRejectedValueOnce(new Error('offline'));
  await controller.sync();
  expect(controller.getState().balances).toBeDefined();
  expect(controller.getState().items).toHaveLength(2);
});

describe('a debt that waits for confirmation', () => {
  const controls = {
    Line: ({ text }: { text: string }) => createElement('p', null, text),
    Button: ({ label }: { label: string }) => createElement('button', null, label),
  };

  /** The debt row as text; "[...]" marks a button. */
  function row(owedMinor: string, waiting: string) {
    return renderToStaticMarkup(createElement(OwnDebt, {
      recipientName: 'Ana', owedMinor, waitingMinor: waiting, currency: 'GBP', saving: false,
      controls: controls as never, onSettle: () => undefined,
    })).replace(/<button>/g, '[').replace(/<\/button>/g, ']').replace(/<[^>]*>/g, '');
  }

  it('adds up only my own unconfirmed payments to that person', () => {
    expect(waitingMinor([
      settlement,
      { ...settlement, id: 's2', amountMinor: '50' },
      { ...settlement, id: 's3', status: 'confirmed' },
      { ...settlement, id: 's4', status: 'cancelled' },
      { ...settlement, id: 's5', status: 'rejected' },
      { ...settlement, id: 's6', fromUserId: 'b', toUserId: 'a' },
      { ...settlement, id: 's7', toUserId: 'c' },
    ], 'a', 'b')).toBe('150');
    expect(waitingMinor([], 'a', 'b')).toBe('0');
  });

  it('does not offer to settle the same money twice', () => {
    expect(row('500', '0')).toBe('[Mark settled · Ana]');
    expect(row('500', '500')).toContain('Waiting for Ana to confirm');
    expect(row('500', '500')).not.toContain('Mark settled');
    expect(row('500', '700')).not.toContain('Mark settled');
    // A new expense came after the payment: the rest can still be paid.
    expect(row('800', '500')).toMatch(/Waiting for Ana to confirm .*\[Mark settled · Ana\]/);
  });

  it('explains when a pending payment was already recorded', async () => {
    const { api, controller } = setup();
    await controller.start();

    api.settle.mockRejectedValueOnce(new ExpenseRequestError(409, 'SETTLEMENT_BALANCE_EXCEEDED'));
    expect(await controller.settle({ toUserId: 'b', amountMinor: '500' })).toBe(false);
    expect(controller.getState().notice).toBe(
      'You already recorded this payment. Wait for them to confirm it, or cancel it first.',
    );
  });
});
