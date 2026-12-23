export class ExpenseError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
  }
}

export function invalid(): never {
  throw new ExpenseError(400, 'INVALID_EXPENSE');
}
