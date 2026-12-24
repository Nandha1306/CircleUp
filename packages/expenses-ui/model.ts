export type ExpenseMember = { userId: string; role: string; displayName?: string };
export type Share = { userId: string; amountMinor: string };
export type Split =
  | { mode: 'equal'; userIds: string[] }
  | { mode: 'fixed'; shares: Share[] }
  | { mode: 'percent'; shares: { userId: string; basisPoints: number }[] };
export type ExpenseInput = {
  description: string;
  payerId: string;
  totalMinor: string;
  split: Split;
};
export type Expense = {
  id: string;
  description: string;
  payerId: string;
  totalMinor: string;
  currency: string;
  shares: Share[];
  createdAt: string;
};
export type Payment = { fromUserId: string; toUserId: string; amountMinor: string };
export type Balances = {
  currency: string;
  balances: { userId: string; netMinor: string }[];
  suggestedPayments: Payment[];
};
export type SettlementInput = { toUserId: string; amountMinor: string };
export type Settlement = Payment & { id: string; status: 'pending' | 'confirmed' };
export type ExpensePage = { items: Expense[]; nextCursor?: string };
export type SettlementPage = { items: Settlement[]; nextCursor?: string };

export interface ExpenseApi {
  balances(signal: AbortSignal): Promise<Balances>;
  list(cursor: string | undefined, signal: AbortSignal): Promise<ExpensePage>;
  settlements(cursor: string | undefined, signal: AbortSignal): Promise<SettlementPage>;
  confirm(id: string, key: string, signal: AbortSignal): Promise<Settlement>;
  create(input: ExpenseInput, key: string, signal: AbortSignal): Promise<Expense>;
  settle(input: SettlementInput, key: string, signal: AbortSignal): Promise<Settlement>;
}

export class ExpenseRequestError extends Error {
  constructor(readonly status: number) {
    super('Expense request failed');
  }
}
