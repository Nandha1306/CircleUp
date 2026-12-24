import { describe, expect, it } from 'vitest';
import { parseExpense } from '../services/expenses/src/split.js';

const a = 'aaaaaaaa-0000-4000-8000-000000000001';
const b = 'bbbbbbbb-0000-4000-8000-000000000002';
const c = 'cccccccc-0000-4000-8000-000000000003';
const base = { description: '  Lunch  ', payerId: a, totalMinor: '100' };

describe('expense allocation', () => {
  it('uses normalized UUID order for equal remainders and trims descriptions', () => {
    const result = parseExpense({ ...base, split: { mode: 'equal', userIds: [c, b, a.toUpperCase()] } });
    expect(result.input.description).toBe('Lunch');
    expect(result.shares).toEqual([
      { userId: a, amountMinor: '34' },
      { userId: b, amountMinor: '33' },
      { userId: c, amountMinor: '33' },
    ]);
  });

  it('allocates large amounts exactly using largest percentage remainders', () => {
    const result = parseExpense({
      ...base, totalMinor: '999999999999999999',
      split: { mode: 'percent', shares: [
        { userId: c, basisPoints: 0 },
        { userId: b, basisPoints: 6667 },
        { userId: a, basisPoints: 3333 },
      ] },
    });
    expect(result.shares.map(s => s.amountMinor)).toEqual([
      '333300000000000000', '666699999999999999', '0',
    ]);
    expect(result.shares.reduce((sum, s) => sum + BigInt(s.amountMinor), 0n)).toBe(999999999999999999n);
  });

  it('preserves fixed amounts including zero', () => {
    expect(parseExpense({ ...base, split: { mode: 'fixed', shares: [
      { userId: b, amountMinor: '0' }, { userId: a, amountMinor: '100' },
    ] } }).shares).toEqual([{ userId: a, amountMinor: '100' }, { userId: b, amountMinor: '0' }]);
  });

  it('rejects malformed input, duplicate IDs, and inconsistent splits', () => {
    const invalid = [
      { ...base, description: '  ', split: { mode: 'equal', userIds: [a] } },
      { ...base, totalMinor: '1.5', split: { mode: 'equal', userIds: [a] } },
      { ...base, totalMinor: '1000000000000000000', split: { mode: 'equal', userIds: [a] } },
      { ...base, totalMinor: '01', split: { mode: 'equal', userIds: [a] } },
      { ...base, totalMinor: '100\n', split: { mode: 'equal', userIds: [a] } },
      { ...base, payerId: a + '\n', split: { mode: 'equal', userIds: [a] } },
      { ...base, split: { mode: 'fixed', shares: [{ userId: a, amountMinor: '100\n' }] } },
      { ...base, split: { mode: 'equal', userIds: [a, a.toUpperCase()] } },
      { ...base, split: { mode: 'equal', userIds: ['bad'] } },
      { ...base, split: { mode: 'fixed', shares: [{ userId: a, amountMinor: '99' }] } },
      { ...base, split: { mode: 'percent', shares: [{ userId: a, basisPoints: 9999 }] } },
      { ...base, split: { mode: 'percent', shares: [{ userId: a, basisPoints: 10000.1 }] } },
      { ...base, split: { mode: 'percent', shares: [{ userId: a, basisPoints: '10000' }] } },
      { ...base, split: { mode: 'equal', userIds: [] } },
      { ...base, actorId: b, split: { mode: 'equal', userIds: [a] } },
      { ...base, split: { mode: 'equal', userIds: [a], extra: true } },
    ];
    for (const body of invalid) expect(() => parseExpense(body)).toThrow();
  });

  it('keeps sums exact for small totals and equal percentage ties', () => {
    const result = parseExpense({ ...base, totalMinor: '1', split: { mode: 'percent', shares: [
      { userId: c, basisPoints: 0 }, { userId: b, basisPoints: 5000 }, { userId: a, basisPoints: 5000 },
    ] } });
    expect(result.shares.map(s => s.amountMinor)).toEqual(['1', '0', '0']);
  });
});
