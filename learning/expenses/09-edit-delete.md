# 09. Edit and delete expenses

Previous: [08. Expense policy administration](08-policy-administration.md) · [Index](README.md) · Next: [10. Payment reminders](10-payment-reminders.md)

APP-US-032 lets the expense creator or circle owner edit or soft-delete an
expense until any later settlement (pending or confirmed) exists in that
circle. Deleted expenses remain visible in history but are excluded from
balances.

## Before and after

| Before | After |
| --- | --- |
| Expenses could only be created and listed | Expenses can be edited (`PUT`) and soft-deleted (`DELETE`) |
| Corrections always required a manual offset | Unlocked mistakes can be fixed in place by creator or owner |
| No lock after settlements existed | Any pending or confirmed settlement at or after `created_at` locks the expense |

## Schema and locking

[Migration 005](../../services/expenses/migrations/005_expense_edit_delete.sql)
adds soft-delete columns and a mutation receipt table:

```sql
ALTER TABLE expenses
  ADD COLUMN updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN deleted_at timestamptz(3),
  ADD COLUMN deleted_by uuid;

CREATE TABLE expense_mutation_receipts (
  group_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  action text NOT NULL CHECK (action IN ('edit', 'delete')),
  expense_id uuid NOT NULL REFERENCES expenses(id),
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (group_id, actor_id, idempotency_key)
);
```

Both `editExpense` and `deleteExpense` in
[repository.ts](../../services/expenses/src/repository.ts) lock the group
ledger row (`lockLedger`) before checking the expense and later settlements,
so a concurrent settlement cannot slip between the check and the write:

```ts
const { rowCount } = await client.query(
  `SELECT 1 FROM expense_settlements
    WHERE group_id=$1 AND created_at >= $2
    LIMIT 1`,
  [groupId, expenseCreatedAt],
);

if (rowCount) throw new ExpenseError(409, 'EXPENSE_LOCKED');
```

## Balances, history and exports

- `getBalances` in [settlements.ts](../../services/expenses/src/settlements.ts)
  filters `deleted_at IS NULL` so deleted expenses stop affecting net balances
  and suggested payments.
- `listExpenses` still returns deleted rows with `deletedAt` set, plus
  `actorId`, `updatedAt` and `locked`.
- `memberExport` in [export.ts](../../services/expenses/src/export.ts) includes
  `deletedAt` on exported expenses.

## Shared web and mobile UI

[Expenses.tsx](../../packages/expenses-ui/Expenses.tsx) shows **Edit** and
**Delete** (with inline confirmation) only when `!deleted && !locked &&
(item.actorId === selfId || isOwner)`. In
[controller.ts](../../packages/expenses-ui/controller.ts), `403
EXPENSE_ACCESS_DENIED` and `409` (`EXPENSE_LOCKED`, `EXPENSE_DELETED`) keep
the loaded screen visible with a clear notice instead of wiping all data.

## Limitations

The expense event-worker test fixture truncates `expense_mutation_receipts`
alongside `expenses`. PostgreSQL requires both tables in the same reset because
the receipts retain a foreign key to the expense history.

- The event schema (`docs v2/valkey-events.schema.json`) is unchanged; no new
  `expense.updated` / `expense.deleted` events were added.
- Physical Android phone acceptance remains pending.
