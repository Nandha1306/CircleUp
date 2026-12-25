/** An error with the HTTP status and public code to return. */
export class ExpenseError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

/** Reject bad expense input with a 400. */
export function invalid(): never {
  throw new ExpenseError(400, 'INVALID_EXPENSE');
}
