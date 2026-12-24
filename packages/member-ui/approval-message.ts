export function approvalError(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 400) return 'Use your parent’s email, not your own.';
  if (status === 403) return 'A parent must be 18 or older.';
  if (status === 404) return 'Request not found.';
  if (status === 409) return 'Request closed, or two parents already asked.';
  if (status === 429) return 'Try again tomorrow.';
  return error instanceof Error ? error.message : 'Request failed.';
}
