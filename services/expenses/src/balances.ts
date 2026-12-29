/** An expense as the balance calculation needs it. */
export type LedgerExpense = Readonly<{
  id: string;
  payerId: string;
  totalMinor: string;
  currency: string;
  shares: readonly Readonly<{ userId: string; amountMinor: string }>[];
}>;

/** A repayment as the balance calculation needs it. */
export type LedgerSettlement = Readonly<{
  id: string;
  fromUserId: string;
  toUserId: string;
  amountMinor: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'rejected';
}>;

/** Each person's net position plus a short list of payments that would settle up. */
export type Balances = {
  currency: string;
  balances: { userId: string; netMinor: string }[];
  suggestedPayments: { fromUserId: string; toUserId: string; amountMinor: string }[];
};

/** The ledger data is inconsistent or too large to report. */
export class BalanceError extends Error {
  constructor(readonly code: 'INVALID_LEDGER' | 'BALANCE_RANGE') {
    super(code === 'BALANCE_RANGE' ? 'Balance exceeds supported range' : 'Invalid ledger');
    this.name = 'BalanceError';
  }
}

// Largest amount the database columns can hold (18 digits).
const maxMinor = 999999999999999999n;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Abort the calculation on bad ledger data. */
function invalid(): never {
  throw new BalanceError('INVALID_LEDGER');
}

/** Require a plain object. */
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

/** Require a UUID and return it in lower case. */
function uuid(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 36 || !uuidPattern.test(value)) invalid();
  return value.toLowerCase();
}

/** Require a three-letter currency code. */
function currencyCode(value: unknown): string {
  if (typeof value !== 'string' || value.length !== 3 || !/^[A-Z]{3}$/.test(value)) invalid();
  return value;
}

/** Parse a money string into a BigInt, optionally allowing zero. */
function amount(value: unknown, allowZero = false): bigint {
  if (
    typeof value !== 'string' ||
    value.length > 18 ||
    !/^(0|[1-9][0-9]{0,17})$/.test(value) ||
    /[^0-9]/.test(value)
  ) {
    invalid();
  }

  const result = BigInt(value);
  if (!allowZero && result === 0n) invalid();

  return result;
}

/** Compute net balances: paid money is positive, owed money is negative. */
export function calculateBalances(
  currency: string,
  expenses: readonly LedgerExpense[],
  settlements: readonly LedgerSettlement[] = [],
): Balances {
  const checkedCurrency = currencyCode(currency);

  if (!Array.isArray(expenses) || !Array.isArray(settlements)) invalid();
  const nets = new Map<string, bigint>();
  const expenseIds = new Set<string>();
  const settlementIds = new Set<string>();

  /** Move one person's net balance up or down. */
  function add(userId: string, delta: bigint): void {
    nets.set(userId, (nets.get(userId) ?? 0n) + delta);
  }

  for (const input of expenses) {
    const expense = record(input);
    const id = uuid(expense.id);
    if (expenseIds.has(id)) invalid();
    expenseIds.add(id);
    if (currencyCode(expense.currency) !== checkedCurrency) invalid();
    const payer = uuid(expense.payerId);
    const total = amount(expense.totalMinor);

    if (!Array.isArray(expense.shares) || expense.shares.length === 0) invalid();
    const participants = new Set<string>();
    let sum = 0n;

    add(payer, total);

    for (const inputShare of expense.shares) {
      const share = record(inputShare);
      const user = uuid(share.userId);
      if (participants.has(user)) invalid();
      participants.add(user);
      const part = amount(share.amountMinor, true);

      sum += part;
      add(user, -part);
    }

    if (sum !== total) invalid();
  }

  for (const input of settlements) {
    const settlement = record(input);
    const id = uuid(settlement.id);
    if (settlementIds.has(id)) invalid();
    settlementIds.add(id);
    const from = uuid(settlement.fromUserId);
    const to = uuid(settlement.toUserId);
    if (from === to) invalid();
    const paid = amount(settlement.amountMinor);

    if (
      settlement.status !== 'pending' && settlement.status !== 'confirmed' &&
      settlement.status !== 'cancelled' && settlement.status !== 'rejected'
    ) invalid();

    if (settlement.status === 'confirmed') {
      add(from, paid);
      add(to, -paid);
    }
  }

  // Sorted by user id so the same ledger always gives the same answer.
  const balances = [...nets.entries()]
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([userId, net]) => {
      if (net > maxMinor || net < -maxMinor) throw new BalanceError('BALANCE_RANGE');
      return { userId, netMinor: net.toString() };
    });

  // Suggest payments by matching those who owe with those who are owed, one pair at a time.
  const debtors: { userId: string; remaining: bigint }[] = [];
  const creditors: { userId: string; remaining: bigint }[] = [];

  for (const { userId } of balances) {
    const net = nets.get(userId)!;
    if (net < 0n) debtors.push({ userId, remaining: -net });
    if (net > 0n) creditors.push({ userId, remaining: net });
  }

  const suggestedPayments: Balances['suggestedPayments'] = [];
  let debtorIndex = 0;
  let creditorIndex = 0;

  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const payment = debtor.remaining < creditor.remaining ? debtor.remaining : creditor.remaining;

    suggestedPayments.push({
      fromUserId: debtor.userId,
      toUserId: creditor.userId,
      amountMinor: payment.toString(),
    });

    debtor.remaining -= payment;
    creditor.remaining -= payment;
    if (debtor.remaining === 0n) debtorIndex++;
    if (creditor.remaining === 0n) creditorIndex++;
  }

  return { currency: checkedCurrency, balances, suggestedPayments };
}
