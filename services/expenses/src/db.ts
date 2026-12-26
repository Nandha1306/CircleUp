import pg from 'pg';

/** Connection pool for the Expenses database, with timeouts so a stuck query cannot hang. */
export function createExpensePool(connectionString = process.env.EXPENSES_DATABASE_URL) {
  if (!connectionString) throw new Error('EXPENSES_DATABASE_URL is required');

  return new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
}

/** Readiness check: fail if any expected table is missing. */
export async function checkExpenseDatabase(pool: pg.Pool) {
  const { rows } = await pool.query(
    `SELECT enabled FROM expense_policy WHERE singleton
      AND to_regclass('expense_ledgers') IS NOT NULL
      AND to_regclass('expenses') IS NOT NULL
      AND to_regclass('expense_shares') IS NOT NULL
      AND to_regclass('expense_event_outbox') IS NOT NULL
      AND to_regclass('expense_payment_reminders') IS NOT NULL
      AND to_regclass('expense_settlements') IS NOT NULL
      AND to_regclass('expense_confirmation_receipts') IS NOT NULL
      AND to_regclass('expense_parent_payment_requests') IS NOT NULL
      AND to_regclass('expense_parent_decision_receipts') IS NOT NULL
      AND to_regclass('expense_policy_overrides') IS NOT NULL
      AND to_regclass('expense_policy_audit') IS NOT NULL
      AND to_regclass('expense_policy_receipts') IS NOT NULL
      AND to_regclass('expense_policy_revision_seq') IS NOT NULL
      AND to_regclass('expense_mutation_receipts') IS NOT NULL`,
  );

  if (!rows.length) throw new Error('Expense schema unavailable');
}
