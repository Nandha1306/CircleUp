import { invalid } from './errors.js';

// Amounts are whole minor units held as BigInt, so no money is lost to floating point.
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positive = /^[1-9][0-9]{0,17}$/;
const nonnegative = /^(0|[1-9][0-9]{0,17})$/;

/** One person's part of an expense. */
export type Share = { userId: string; amountMinor: string };

/** A new expense, split equally, by fixed amounts or by percent. */
export type ExpenseInput = {
  description: string;
  payerId: string;
  totalMinor: string;
  split:
    | { mode: 'equal'; userIds: string[] }
    | { mode: 'fixed'; shares: Share[] }
    | { mode: 'percent'; shares: { userId: string; basisPoints: number }[] };
};

/** Require a plain JSON object. */
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

/** Require exactly these fields, no more and no fewer. */
function keys(value: Record<string, unknown>, expected: string[]) {
  if (Object.keys(value).length !== expected.length || expected.some(key => !(key in value))) {
    invalid();
  }
}

/** Require a UUID and return it in lower case. */
export function normalizedId(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value)) invalid();
  return value.toLowerCase();
}

/** Parse a money string into a BigInt. */
function amount(value: unknown, allowZero: boolean): bigint {
  if (
    typeof value !== 'string' ||
    value.length > 18 ||
    /[^0-9]/.test(value) ||
    !(allowZero ? nonnegative : positive).test(value)
  ) {
    invalid();
  }

  return BigInt(value);
}

/** Validate an expense and compute each person's share so the shares add up to the total. */
export function parseExpense(value: unknown): { input: ExpenseInput; shares: Share[] } {
  const body = object(value);

  keys(body, ['description', 'payerId', 'totalMinor', 'split']);
  if (typeof body.description !== 'string' || body.description.length > 200) invalid();
  const description = body.description.trim();
  if (!description) invalid();
  const payerId = normalizedId(body.payerId);
  const total = amount(body.totalMinor, false);
  const split = object(body.split);
  const mode = split.mode;
  if (mode !== 'equal' && mode !== 'fixed' && mode !== 'percent') invalid();
  keys(split, ['mode', mode === 'equal' ? 'userIds' : 'shares']);
  const entries = mode === 'equal' ? split.userIds : split.shares;
  if (!Array.isArray(entries) || !entries.length) invalid();
  const seen = new Set<string>();

  const rows = entries
    .map(entry => {
      let userId: string;
      let weight: bigint;

      if (mode === 'equal') {
        userId = normalizedId(entry);
        weight = 1n;
      } else {
        const item = object(entry);

        keys(item, ['userId', mode === 'fixed' ? 'amountMinor' : 'basisPoints']);
        userId = normalizedId(item.userId);

        if (mode === 'fixed') weight = amount(item.amountMinor, true);
        else {
          if (
            typeof item.basisPoints !== 'number' ||
            !Number.isInteger(item.basisPoints) ||
            item.basisPoints < 0 ||
            item.basisPoints > 10000
          ) {
            invalid();
          }

          weight = BigInt(item.basisPoints);
        }
      }

      if (seen.has(userId)) invalid();
      seen.add(userId);

      return { userId, weight };
    })
    .sort((a, b) => a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

  const weightTotal = rows.reduce((sum, row) => sum + row.weight, 0n);

  // Percent is given in basis points: 10000 means 100%.
  if ((mode === 'fixed' && weightTotal !== total) || (mode === 'percent' && weightTotal !== 10000n)) {
    invalid();
  }

  // Round everyone down first, then hand out the leftover minor units.
  const allocations = rows.map(row => {
    const numerator = mode === 'fixed' ? row.weight : total * row.weight;
    const divisor = mode === 'fixed' ? 1n : weightTotal;

    return { ...row, amount: numerator / divisor, remainder: numerator % divisor };
  });

  let remaining = total - allocations.reduce((sum, row) => sum + row.amount, 0n);

  // Largest remainder first; the user id breaks ties so the result is repeatable.
  const ranked = [...allocations]
    .filter(row => row.weight > 0n)
    .sort((a, b) =>
      a.remainder > b.remainder
        ? -1
        : a.remainder < b.remainder
          ? 1
          : a.userId < b.userId
            ? -1
            : a.userId > b.userId
              ? 1
              : 0,
    );

  for (const row of ranked) {
    if (!remaining) break;
    row.amount++;
    remaining--;
  }

  if (remaining) throw new Error('Allocation invariant failed');

  const shares = allocations.map(row => ({
    userId: row.userId,
    amountMinor: row.amount.toString(),
  }));

  // Sorted form of the input, so the same expense always has the same fingerprint.
  const normalizedSplit: ExpenseInput['split'] =
    mode === 'equal'
      ? { mode, userIds: rows.map(row => row.userId) }
      : mode === 'fixed'
        ? {
            mode,
            shares: rows.map(row => ({ userId: row.userId, amountMinor: row.weight.toString() })),
          }
        : {
            mode,
            shares: rows.map(row => ({ userId: row.userId, basisPoints: Number(row.weight) })),
          };

  return {
    input: { description, payerId, totalMinor: total.toString(), split: normalizedSplit },
    shares,
  };
}
