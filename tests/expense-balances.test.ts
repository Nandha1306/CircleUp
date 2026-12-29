import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import {
  BalanceError,
  calculateBalances,
  type Balances,
  type LedgerExpense,
  type LedgerSettlement,
} from '../services/expenses/src/balances';

const id = (n: number) => 'abcdef00-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const expense = (
  n: number,
  payer: number,
  shares: [number, string][],
  totalMinor: string,
): LedgerExpense => ({
  id: id(n),
  payerId: id(payer),
  totalMinor,
  currency: 'INR',
  shares: shares.map(([user, amountMinor]) => ({ userId: id(user), amountMinor })),
});
const settlement = (
  n: number,
  from: number,
  to: number,
  amountMinor: string,
  status: LedgerSettlement['status'],
): LedgerSettlement => ({
  id: id(n),
  fromUserId: id(from),
  toUserId: id(to),
  amountMinor,
  status,
});

function checkPayments(result: Balances) {
  const remaining = new Map(result.balances.map(({ userId, netMinor }) => [userId, BigInt(netMinor)]));
  expect([...remaining.values()].reduce((sum, net) => sum + net, 0n)).toBe(0n);
  const active = result.balances.filter(({ netMinor }) => BigInt(netMinor) !== 0n).length;
  expect(result.suggestedPayments.length).toBeLessThanOrEqual(Math.max(0, active - 1));
  for (const { fromUserId, toUserId, amountMinor } of result.suggestedPayments) {
    const payment = BigInt(amountMinor);
    expect(payment > 0n).toBe(true);
    expect(fromUserId).not.toBe(toUserId);
    expect(remaining.has(fromUserId) && remaining.has(toUserId)).toBe(true);
    remaining.set(fromUserId, remaining.get(fromUserId)! + payment);
    remaining.set(toUserId, remaining.get(toUserId)! - payment);
  }
  expect([...remaining.values()].every((net) => net === 0n)).toBe(true);
}

describe('calculateBalances', () => {
  it('calculates payer shares, multiple expenses and departed participants', () => {
    const result = calculateBalances('INR', [
      expense(10, 1, [[1, '40'], [2, '60']], '100'),
      expense(11, 2, [[2, '20'], [3, '30']], '50'),
    ]);
    expect(result.balances).toEqual([
      { userId: id(1), netMinor: '60' },
      { userId: id(2), netMinor: '-30' },
      { userId: id(3), netMinor: '-30' },
    ]);
    expect(result.suggestedPayments).toEqual([
      { fromUserId: id(2), toUserId: id(1), amountMinor: '30' },
      { fromUserId: id(3), toUserId: id(1), amountMinor: '30' },
    ]);
    checkPayments(result);
  });

  it('ignores pending settlements and applies confirmed overpayments in the correct direction', () => {
    const expenses = [expense(10, 1, [[2, '100']], '100')];
    const pending = settlement(20, 4, 5, '10', 'pending');
    expect(calculateBalances('INR', expenses, [pending])).toEqual(calculateBalances('INR', expenses));
    expect(calculateBalances('INR', expenses, [
      settlement(22, 4, 5, '10', 'cancelled'),
      settlement(23, 5, 4, '10', 'rejected'),
    ])).toEqual(calculateBalances('INR', expenses));
    const result = calculateBalances('INR', expenses, [pending, settlement(21, 2, 1, '130', 'confirmed')]);
    expect(result.balances).toEqual([
      { userId: id(1), netMinor: '-30' },
      { userId: id(2), netMinor: '30' },
    ]);
    checkPayments(result);
  });

  it('handles empty ledgers, self shares and zero shares', () => {
    expect(calculateBalances('USD', [])).toEqual({ currency: 'USD', balances: [], suggestedPayments: [] });
    const result = calculateBalances('USD', [{ ...expense(10, 1, [[1, '5'], [2, '0']], '5'), currency: 'USD' }]);
    expect(result.balances).toEqual([{ userId: id(1), netMinor: '0' }, { userId: id(2), netMinor: '0' }]);
    checkPayments(result);
  });

  it('normalizes IDs and rejects duplicate rows and participants', () => {
    const row = expense(10, 1, [[2, '1']], '1');
    expect(calculateBalances('INR', [{ ...row, payerId: row.payerId.toUpperCase() }]))
      .toEqual(calculateBalances('INR', [row]));
    const invalid = [
      () => calculateBalances('INR', [row, { ...row, id: row.id.toUpperCase() }]),
      () => calculateBalances('INR', [expense(10, 1, [[2, '1'], [2, '1']], '2')]),
      () => calculateBalances('INR', [{ ...row, shares: [
        { userId: id(2), amountMinor: '1' },
        { userId: id(2).toUpperCase(), amountMinor: '0' },
      ] }]),
      () => calculateBalances('INR', [], [
        settlement(20, 1, 2, '1', 'pending'),
        { ...settlement(20, 1, 2, '1', 'confirmed'), id: id(20).toUpperCase() },
      ]),
    ];
    for (const run of invalid) expect(run).toThrow(BalanceError);
  });

  it('rejects malformed boundary values and invalid ledger relationships', () => {
    const row = expense(10, 1, [[2, '1']], '1');
    const pay = settlement(20, 2, 1, '1', 'pending');
    const unsafe = (currency: unknown, expenses: unknown, settlements: unknown = []) =>
      calculateBalances(currency as string, expenses as LedgerExpense[], settlements as LedgerSettlement[]);
    const cases: [unknown, unknown, unknown?][] = [
      ['inr', [row]], ['INR\n', [row]], [null, []], ['INR', null], ['INR', {}],
      ['INR', [null]], ['INR', [row], null], ['INR', [row], [null]],
      ['INR', [{ ...row, id: 'bad' }]], ['INR', [{ ...row, payerId: null }]],
      ['INR', [{ ...row, currency: 'USD' }]], ['INR', [{ ...row, shares: null }]],
      ['INR', [{ ...row, shares: [] }]], ['INR', [{ ...row, shares: [null] }]],
      ['INR', [{ ...row, shares: [{ userId: 'bad', amountMinor: '1' }] }]],
      ['INR', [{ ...row, totalMinor: '2' }]],
      ['INR', [], [{ ...pay, fromUserId: pay.toUserId }]],
      ['INR', [], [{ ...pay, status: 'paid' }]],
      ['INR', [], [{ ...pay, amountMinor: '0' }]],
    ];
    for (const value of ['0', '01', '-1', '1.0', '1e2', '1\n', '1000000000000000000', 1, null]) {
      cases.push(['INR', [{ ...row, totalMinor: value }]]);
    }
    for (const value of ['01', '-1', '1.0', 1, null]) {
      cases.push(['INR', [{ ...row, shares: [{ userId: id(2), amountMinor: value }] }]]);
    }
    for (const args of cases) {
      try {
        unsafe(...args);
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(BalanceError);
        expect((error as BalanceError).code).toBe('INVALID_LEDGER');
        expect((error as Error).message).toBe('Invalid ledger');
      }
    }
  });

  it('uses exact integers and checks only final net ranges', () => {
    const max = '999999999999999999';
    const first = expense(10, 1, [[2, max]], max);
    const second = expense(11, 1, [[2, max]], max);
    const reverse = expense(12, 2, [[1, max]], max);
    const result = calculateBalances('INR', [first, second, reverse]);
    expect(result.balances[0].netMinor).toBe(max);
    expect(result).toEqual(calculateBalances('INR', [reverse, second, first]));
    checkPayments(result);
    const settled = calculateBalances('INR', [first, second], [
      settlement(20, 2, 1, max, 'confirmed'),
    ]);
    expect(settled).toEqual(calculateBalances('INR', [first]));
    checkPayments(settled);
    try {
      calculateBalances('INR', [first, second]);
      throw new Error('Expected overflow');
    } catch (error) {
      expect(error).toBeInstanceOf(BalanceError);
      expect((error as BalanceError).code).toBe('BALANCE_RANGE');
    }
  });

  it('is deterministic under permutation and does not mutate inputs', () => {
    const rows = [
      expense(10, 1, [[2, '3'], [3, '5']], '8'),
      expense(11, 3, [[4, '4'], [1, '2']], '6'),
    ];
    const payments = [settlement(20, 2, 1, '1', 'confirmed'), settlement(21, 4, 3, '2', 'pending')];
    const before = JSON.stringify([rows, payments]);
    const result = calculateBalances('INR', rows, payments);
    const permuted = rows.map((row) => ({ ...row, shares: [...row.shares].reverse() })).reverse();
    expect(calculateBalances('INR', permuted, [...payments].reverse())).toEqual(result);
    expect(JSON.stringify([rows, payments])).toBe(before);
    checkPayments(result);
  });

  it('preserves balances when replaying suggestions across seeded ledgers', () => {
    let seed = 12345;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    for (let trial = 0; trial < 100; trial++) {
      const rows: LedgerExpense[] = [];
      const payments: LedgerSettlement[] = [];
      for (let i = 0; i < 12; i++) {
        const a = random(8) + 1;
        const b = (a + random(7)) % 8 + 1;
        const x = random(10000) + 1;
        const y = random(10000) + 1;
        rows.push(expense(100 + i, random(8) + 1, [[a, String(x)], [b, String(y)]], String(x + y)));
        payments.push(settlement(200 + i, a, b, String(random(10000) + 1), random(2) ? 'confirmed' : 'pending'));
      }
      const result = calculateBalances('INR', rows, payments);
      checkPayments(result);
      expect(calculateBalances('INR', [...rows].reverse(), [...payments].reverse())).toEqual(result);
    }
  });

  it('matches the OpenAPI Balances schema', () => {
    const document = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
    const ajv = new Ajv();
    addFormats(ajv);
    const validate = ajv.compile(document.components.schemas.Balances);
    expect(validate(calculateBalances('INR', [expense(10, 1, [[2, '123']], '123')]))).toBe(true);
  });
});
