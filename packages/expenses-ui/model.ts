/** A group member as the expenses screens need them. */
export type ExpenseMember = { userId: string; role: string; displayName?: string };

/** One person's part of an amount, in minor units such as paise or cents. */
export type Share = { userId: string; amountMinor: string };

/** How an expense is divided: equally, by fixed amounts, or by percentage. */
export type Split =
  | { mode: 'equal'; userIds: string[] }
  | { mode: 'fixed'; shares: Share[] }
  | { mode: 'percent'; shares: { userId: string; basisPoints: number }[] };

/** What is sent to create an expense. */
export type ExpenseInput = {
  description: string;
  payerId: string;
  totalMinor: string;
  split: Split;
};

/** A saved expense as the service returns it. */
export type Expense = {
  id: string;
  actorId?: string;
  description: string;
  payerId: string;
  totalMinor: string;
  currency: string;
  shares: Share[];
  /** Missing only for expenses saved before split choices were persisted. */
  split?: Split;
  createdAt: string;
  updatedAt?: string;
  deletedAt?: string | null;
  locked?: boolean;
};

/** Money that should move from one member to another. */
export type Payment = { fromUserId: string; toUserId: string; amountMinor: string };

/** Net balance of each member and the suggested payments to settle up. */
export type Balances = {
  currency: string;
  balances: { userId: string; netMinor: string }[];
  suggestedPayments: Payment[];
};

/** A payment the signed-in member says they made. */
export type SettlementInput = { toUserId: string; amountMinor: string };

/** A recorded payment; it counts only after the recipient confirms it. */
export type Settlement = Payment & {
  id: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'rejected';
};

/** A payment the current member confirms they received from a departed debtor. */
export type ReceivedSettlementInput = { fromUserId: string; amountMinor: string };

/** One page of expenses and the cursor for the next one. */
export type ExpensePage = { items: Expense[]; nextCursor?: string };

/** One page of payments and the cursor for the next one. */
export type SettlementPage = { items: Settlement[]; nextCursor?: string };

/** The server calls the expenses controller needs. */
export type PaymentReminder = { id: string; recipientId: string; createdAt: string; nextAllowedAt: string };

export interface ExpenseApi {
  remind(recipientId: string, key: string, signal: AbortSignal): Promise<PaymentReminder>;
  balances(signal: AbortSignal): Promise<Balances>;
  list(cursor: string | undefined, signal: AbortSignal): Promise<ExpensePage>;
  settlements(cursor: string | undefined, signal: AbortSignal): Promise<SettlementPage>;
  confirm(id: string, key: string, signal: AbortSignal): Promise<Settlement>;
  received(input: ReceivedSettlementInput, key: string, signal: AbortSignal): Promise<Settlement>;
  cancel(id: string, key: string, signal: AbortSignal): Promise<void>;
  reject(id: string, key: string, signal: AbortSignal): Promise<void>;
  create(input: ExpenseInput, key: string, signal: AbortSignal): Promise<Expense>;
  edit(id: string, input: ExpenseInput, key: string, signal: AbortSignal): Promise<Expense>;
  remove(id: string, key: string, signal: AbortSignal): Promise<Expense>;
  settle(input: SettlementInput, key: string, signal: AbortSignal): Promise<Settlement>;
}

/** A failed expense request; only the HTTP status and public error code are kept. */
export class ExpenseRequestError extends Error {
  /** Keep the HTTP status and optional code so the controller can decide what to do. */
  constructor(
    readonly status: number,
    readonly code?: string,
  ) {
    super('Expense request failed');
  }
}
