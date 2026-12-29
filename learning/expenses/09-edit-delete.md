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
| Edits always reopened as fixed amounts | Saved equal, fixed or percentage split is restored; old rows use fixed shares |
| Historical shares could be reassigned after departure | Past members can stay or have their share reduced, but cannot gain a larger share or become the new payer |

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

## Preserve splits and protect past members

Migration [006](../../services/expenses/migrations/006_split_input.sql)
stores the original split mode and its inputs as JSON. That lets an edit
screen restore the person's chosen rule instead of silently converting an
equal or percentage split to fixed amounts. Old rows have no saved split, so
the UI falls back to their existing exact shares:

```ts
const split = expense.split ?? { mode: 'fixed' as const, shares: expense.shares };
const selected = new Set(
  split.mode === 'equal'
    ? split.userIds
    : split.shares.map(share => share.userId),
);
```

The editor includes historical participants so the saved shares remain
visible. Under the same ledger lock used for settlement checks, the server
compares each past member's proposed share with the saved share. A share may
remain the same or decrease, but cannot increase; a past member cannot be
made the new payer. The original payer may be retained after leaving. This blocks edits from creating new debt for someone who can
no longer participate.

The shared UI also lets an active creditor record payment already received
from a departed debtor, and lets the named departed recipient confirm an
existing pending payment. Pending payments can be cancelled by their payer
or rejected by their recipient. Closing either way removes its balance
reservation and unlocks expenses that were waiting only on that payment.
An active recipient uses today's circle policy context. A departed recipient
uses the saved settlement's region and organization because their membership
cannot supply those fields. Old rows without a saved scope cannot be confirmed
after departure; the API returns unavailable instead of guessing. See
[settlements.ts](../../services/expenses/src/settlements.ts).

The route passes `departedReceiver: !member.active` explicitly. The `!` operator
means “not”, so an active member sends `false`. Current-member policy is checked
before looking up even an unknown payment id, preserving the existing 403
disabled-policy boundary. Internal global-only callers keep their prior default;
that default is never used to authorize a departed receiver's public request.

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

PR 5 verification: server/mobile TypeScript, ESLint, contracts and both builds
passed. The isolated default suite passed 897 tests and skipped 438 tests that
require explicit integration environments. The final expense and settlement
PostgreSQL run passed 28 tests; UI/balance/live-feed focused tests passed 45.
Pavi and Mohan browser contexts verified preserved split type, live editing,
cancel/reject propagation, past-member visibility and received payments. Real
HTTP checks also verified overpayment refusal, departed receiver-only
confirmation and denial of other circle access. A confirm/cancel race produced
one winner. A stale displayed amount was refused, then succeeded after refresh.

The expense event-worker test fixture truncates `expense_mutation_receipts`
alongside `expenses`. PostgreSQL requires both tables in the same reset because
the receipts retain a foreign key to the expense history.

- Expense edits and deletions already publish their PR 1 live-update events.
  PR 5 adds the `settlement.cancelled` contract and forwards it as a circle
  snapshot change for either cancellation or rejection. The ledger row retains
  the precise final status.
- Physical Android phone acceptance remains pending.
