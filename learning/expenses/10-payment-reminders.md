# 10. Payment reminders

[Previous](09-edit-delete.md) · [Expenses index](README.md) · [Next](11-teacher-splits.md) · [Notifications lesson](../notifications/06-payment-reminders.md)

Before this change, the balance screen displayed suggested payments and members could record repayments. Now a creditor can request an inbox reminder for the debtor in a suggested pair. The ledger remains unchanged. The [route](../../services/expenses/src/routes.ts) verifies the caller and both current memberships, currency and policy context.

## Follow the transaction

The [reminder function](../../services/expenses/src/payment-reminders.ts) begins with the same ledger lock used by expense and settlement writes.

```ts
await client.query('BEGIN');
await assertEnabled(client, context);
await lockLedger(client, groupId, currency);
```

A TypeScript `await` waits for the database result before the next step. The row lock makes simultaneous requests for one group wait for each other. After the lock, the function checks the saved key. The same recipient gets the original response. A different recipient with that key receives a conflict.

```ts
const balances = await readBalances(client, groupId, currency, context);
if (!balances.suggestedPayments.some(payment =>
  payment.fromUserId === recipientId && payment.toUserId === senderId
)) throw new ExpenseError(409, 'PAYMENT_REMINDER_NOT_OWED');
```

The balance reader accepts the existing connection so it sees the locked ledger. Its expense and share queries include `deleted_at IS NULL`, so a soft-deleted expense cannot create a stale suggested payment or reminder. The arrow function tests each suggested payment. For example, if Ben owes Ana, Ana can remind Ben. The database clock sets the next allowed time 24 hours later. The receipt and outbox event commit together. A failed transaction leaves both absent. The event contains IDs only.

```sql
SELECT id, payer_id, total_minor, currency
FROM expenses
WHERE group_id = $1 AND deleted_at IS NULL;
```

`$1` is the current group ID. The matching share query uses the same deletion filter, so the balance calculation cannot reintroduce the removed expense through its shares.

## Screen and retries

The [controller](../../packages/expenses-ui/controller.ts) keeps a key when the result is uncertain. Retrying the same recipient uses that key. A cooldown or rejection leaves the current balance visible. The shared screen offers Remind for the signed-in creditor and a current member.

Run `vitest run tests/payment-reminders-db.test.ts tests/expense-ui.test.ts` with an isolated PostgreSQL test URL. The database tests cover concurrent requests, replay, cooldown, membership and inbox deduplication. Without a test URL they are skipped. To extend the feature, update the shared event schema and its consumer together. Try tracing a replay after a lost HTTP response.

## Verified locally

On 26 December 2026, `pnpm check` passed lint, both TypeScript programs,
contracts (103 paths and 30 event examples), the available test suite
(684 passed, 269 optional-fixture tests skipped), and server/web/admin builds.
The separate fixture-enabled regression run passed all 91 tests across the
expense, reminder, policy-browser and member-export suites, with no skips.

The new reminder cases cover independent recipient pairs, concurrent requests,
replay, the 24-hour boundary, settled debt rejection, and rollback when the
outbox insert fails. The combined edit/delete and reminder regression confirms a
soft-deleted expense no longer creates a reminder or balance. Notification tests
cover duplicate envelope/business IDs,
membership lookup failure, suppressed delivery and inbox-only effects.

Run `APP_US_035_ACCEPTANCE=1` with `NODE_ENV=test` and `pnpm local:up` in the
local fixture environment for the gateway/Chrome scenario in
[payment-reminders-live.ts](../../tests/acceptance/payment-reminders-live.ts).
It passed creditor authorization, cooldown, unchanged balances, the rendered
Remind control and recipient inbox delivery. Run `pnpm local:down` afterwards.
The fixture-generated screenshots show the
[creditor's confirmation](images/payment-reminders-creditor.png) and the
[debtor's inbox](images/payment-reminders-inbox.png). The accounts are synthetic.

The Notifications Docker build, worker missing-configuration checks and Android
bundle export passed. The Android bundle checks JavaScript packaging. Physical
phone acceptance is deferred. Deployment must apply both migrations and run the
existing Expenses publisher plus the new Notifications reminder worker.

After integrating expense edit/delete, the focused reminder and shared expense
UI run passed 26 tests on 26 December 2026. The database case soft-deletes a
current expense and verifies it no longer appears in balances or permits a
reminder.
