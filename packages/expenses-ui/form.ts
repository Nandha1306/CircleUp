import type { ExpenseInput, ExpenseMember, Split } from './model';

/** Accept canonical integer minor units without converting money to Number. */
export function minorUnits(value: string, allowZero = false): string | undefined {
  const text = value.trim();
  if (!/^(0|[1-9][0-9]{0,17})$/.test(text) || (!allowZero && text === '0')) return undefined;
  return text;
}

/** Read the currency's standard fraction digits from the platform's currency data. */
export function currencyScale(currency: string): number {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid currency');

  const scale = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits;

  if (scale === undefined) throw new Error('Currency precision unavailable');

  return scale;
}

/**
 * Some number keypads only offer a comma. Read it as the decimal mark only before one or two final
 * digits, so a thousands separator can never turn into a smaller amount.
 */
function decimalText(value: string): string {
  return value.trim().replace(/^([0-9]+),([0-9]{1,2})$/, '$1.$2');
}

/** Convert a decimal currency amount to exact integer minor units. */
export function currencyMinor(value: string, currency: string, allowZero = false): string | undefined {
  const scale = currencyScale(currency);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(decimalText(value));
  if (!match || (match[2]?.length ?? 0) > scale || match[1].length > 18) return undefined;
  const digits = (match[1] + (match[2] ?? '').padEnd(scale, '0')).replace(/^0+(?=[0-9])/, '');
  return minorUnits(digits, allowZero);
}

/** Format a signed integer amount without converting it to a floating point number. */
export function formatCurrency(amount: string, currency: string): string {
  const scale = currencyScale(currency);
  if (!/^-?(0|[1-9][0-9]*)$/.test(amount)) throw new Error('Invalid amount');
  const negative = amount.startsWith('-');
  const digits = (negative ? amount.slice(1) : amount).padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const fraction = scale ? '.' + digits.slice(-scale) : '';

  return currency + ' ' + (negative ? '-' : '') + whole + fraction;
}

/** Format a non-negative integer amount without the currency prefix for form inputs. */
export function formatInputAmount(amount: string, currency: string): string {
  return formatCurrency(amount, currency).slice(currency.length + 1);
}

/** Convert a percentage with at most two decimals into integer basis points. */
export function basisPoints(value: string): number | undefined {
  const match = /^(0|[1-9][0-9]{0,2})(?:\.([0-9]{1,2}))?$/.exec(decimalText(value));
  if (!match) return undefined;
  const points = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return points <= 10000 ? points : undefined;
}

/** What the add-expense form currently holds, as typed text. */
export type ExpenseDraft = {
  description: string;
  payerId: string;
  total: string;
  mode: Split['mode'];
  participants: Record<string, { selected: boolean; value: string }>;
};

/** Build exactly the payload accepted by the service, or return a safe validation message. */
export function expenseInput(
  draft: ExpenseDraft,
  members: Pick<ExpenseMember, 'userId'>[],
  currency: string,
): { input: ExpenseInput } | { error: string } {
  const description = draft.description.trim();
  const totalMinor = currencyMinor(draft.total, currency);
  const ids = new Set(members.map(member => member.userId));

  if (!description || description.length > 200 || !totalMinor || !ids.has(draft.payerId)) {
    return { error: 'Enter a description, a positive total in the group currency, and a payer.' };
  }

  const selected = Object.entries(draft.participants).filter(([, row]) => row.selected);

  if (!selected.length || selected.some(([id]) => !ids.has(id))) {
    return { error: 'Select at least one current member.' };
  }

  let split: Split;

  if (draft.mode === 'equal') {
    split = { mode: 'equal', userIds: selected.map(([userId]) => userId) };
  } else if (draft.mode === 'fixed') {
    const shares = selected.map(([userId, row]) => ({
      userId,
      amountMinor: currencyMinor(row.value, currency, true),
    }));

    if (
      shares.some(row => row.amountMinor === undefined) ||
      shares.reduce((sum, row) => sum + BigInt(row.amountMinor ?? '0'), 0n) !== BigInt(totalMinor)
    ) {
      return { error: 'Fixed shares must use the currency precision and add up to the total.' };
    }

    split = {
      mode: 'fixed',
      shares: shares.map(row => ({ userId: row.userId, amountMinor: row.amountMinor! })),
    };
  } else {
    const shares = selected.map(([userId, row]) => ({ userId, basisPoints: basisPoints(row.value) }));

    if (
      shares.some(row => row.basisPoints === undefined) ||
      shares.reduce((sum, row) => sum + (row.basisPoints ?? 0), 0) !== 10000
    ) {
      return { error: 'Percentages must have at most two decimal places and add up to 100.' };
    }

    split = {
      mode: 'percent',
      shares: shares.map(row => ({ userId: row.userId, basisPoints: row.basisPoints! })),
    };
  }

  return { input: { description, payerId: draft.payerId, totalMinor, split } };
}
