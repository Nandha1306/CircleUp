/**
 * Nothing is deleted here: shared expenses and repayments belong to every member of the split and
 * hold only the opaque user id. The function exists so that Expenses still confirms the erasure.
 */
export async function eraseMember(): Promise<void> {}
