# Parent payment requests

Previous: [11 · Teacher splits](11-teacher-splits.md) · [Expenses index](README.md)

This lesson follows [11 · Teacher splits](11-teacher-splits.md), which uses the shared expense ledger before parent payments are layered on top. A parent approval records a pending settlement from the student to the person owed. The creditor still confirms receipt through the existing settlement route before balances change. No money is moved by this feature.

## Before and after

| Before | After |
| --- | --- |
| A student can see suggested payments and record a payment they made. | The student can ask one currently linked parent to record a suggested payment. |
| Parents outside a circle have no circle access. | A parent can read and decide only requests addressed to that parent. |
| Settlements become balance changes only after creditor confirmation. | Parent approval creates that same pending settlement; confirmation remains unchanged. |

## Request path

The student screen calls `GET /v1/groups/{groupId}/parent-payment-context` to get the current currency and linked parents. Identity's private `GuardianshipService.ListParents` returns only active parents for an under-18 child. The Expense API separately checks that the student and person owed are active circle members and that the group's expense policy is enabled.

The form accepts a positive whole number of minor units after converting the typed currency amount. It only offers a currently suggested student-to-creditor payment. The server recomputes the pair's current suggested debt while holding the ledger lock. Existing pending settlements and other pending parent requests reserve part of that debt, so multiple requests cannot exceed it.

The request insert is idempotent. The browser keeps one key while retrying the same submission. Reusing that key with changed fields returns a conflict. A parent request stores only the circle, student, selected parent, creditor, amount, currency, status and timestamps. It does not copy the underlying expense description or split.

## Parent decision

The parent inbox is at `GET /v1/parent-payment-requests`; it does not require general circle membership. Before returning or deciding a request, Expenses checks that the current caller is its target parent, the Identity link remains active, and the student and creditor still have valid circle access and matching policy context.

Approval changes the request and inserts an `expense_settlements` row in one database transaction. The settlement uses the student as `from_user_id` and the creditor as `to_user_id`, so the existing creditor confirmation route remains the only operation that changes balances. Decline creates no settlement. Concurrent decisions serialize on the ledger and request row; after one final result, a different decision receives a conflict. Retrying the same decision with the same key returns its recorded result.

```ts
const paymentKey = `parent-request:${row.id}`;
const fingerprint = createHash('sha256')
  .update(JSON.stringify({ toUserId: row.to_user_id, amountMinor: row.amount_minor }))
  .digest('hex');

await client.query(
  `INSERT INTO expense_settlements
    (id,group_id,currency,from_user_id,to_user_id,amount_minor,idempotency_key,fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
  [settlementId,row.group_id,row.currency,row.child_id,row.to_user_id,
   row.amount_minor,paymentKey,fingerprint],
);
```

This is the real settlement insert from `decideParentRequest`. It uses the same transaction connection that later updates the parent request. If either statement fails, the `ROLLBACK` removes both changes.

The parent screen gives each request its own retry key. The student screen looks up the linked settlement in the existing payment history and labels an approved request as awaiting creditor confirmation while that settlement is pending; after refresh it shows confirmed. Both screens keep request errors separate from the unrelated expense history.

## Storage and authorization

`services/expenses/migrations/005_parent_payment_requests.sql` creates the request and decision receipt tables. The migration is intentionally service-owned and does not read Identity's database. Identity exposes the small private `ListParents` RPC over the existing mTLS listener; the Guardian service has a separate authorized client list so that permission does not grant access to Profile or other Identity RPCs.

`services/expenses/src/parent-payments.ts` owns request storage and ledger locking. `services/expenses/src/routes.ts` checks member-session identity, current circle membership and policy context. `services/expenses/src/guardians.ts` is the narrow private client. `packages/expenses-ui/parent-payments-api.ts` is separate from `ExpenseApi`, so existing settlement callers keep their interface. The shared form is in `packages/expenses-ui/Expenses.tsx`; the parent's inbox is part of `packages/groups-ui/Family.tsx`, which is already shown outside the circle-membership screen on web and mobile.

## Limits and verification

There is no automatic expiry or cancel action. A withdrawn parent link blocks new actions; history stays available to the student. The parent inbox filters out requests whose child or creditor no longer has valid circle access. Approval is only a request record plus a pending settlement; it is not proof of payment.

Focused verification commands and results are recorded with the task handoff. Run database tests against the disposable local Expenses database, and exercise the mTLS Identity RPC with the dedicated Guardian workload certificate. Phone acceptance remains a separate last step after web and database checks.

### Local verification for APP-US-033

- `pnpm check`: lint, root/mobile TypeScript, API/RPC contracts, server/web/admin builds passed; 702 tests passed and 281 fixture-dependent tests skipped. On this Windows machine, `OPENSSL_BIN` points to the installed Git OpenSSL executable before running TLS tests.
- With disposable PostgreSQL URLs set privately, `pnpm exec vitest run tests/parent-payment-requests-db.test.ts tests/parent-payment-api.test.ts tests/parent-payment-guardian-rpc.test.ts tests/member-export-db.test.ts`: all 23 tests passed. These cover simultaneous requests and decisions, exactly one pending settlement, creditor confirmation, cursor/account isolation, withdrawn links, disabled policy, dependency failures, migration readiness and redacted exports.
- After integrating release 06487c3, all 104 tests in 14 Expenses, parent-payment and member-export files passed with PostgreSQL, disposable Valkey and policy-browser fixtures enabled; none were skipped in this run. Deleted expenses are excluded from debt, and concurrent expense deletion versus parent approval permits only one action to succeed.
- Set `APP_US_033_ACCEPTANCE=1` and `NODE_ENV=test`, then run `pnpm local:up`: real local Identity, Groups, Expenses and gateway services plus Chrome passed the student request and Family approval flow. A parent outside the circle could approve only their own request; withdrawal blocked approval; only creditor confirmation changed balances. The browser also verified `INR 1.00`, rather than exposing `100` minor units, and the approved history row. `pnpm local:down` stopped the fixture services afterwards.
- Android JavaScript export passed (4.3 MB). This verifies compilation, not installation, Android permissions, device networking or physical-phone acceptance.

Physical-phone acceptance and deployed verification with the real Expenses workload certificate remain pending. Configure `EXPENSES_IDENTITY_TARGET`, `EXPENSES_IDENTITY_TLS_DIR` and Identity's `IDENTITY_GUARDIAN_CLIENT_FINGERPRINTS` before deployed acceptance. Mohan authorized committing, pushing and opening the PR after these checks. The Tracker spreadsheet still requires its own update.

The export fixture now waits for database client sockets to close before dropping its own disposable database, avoiding forced-disconnect errors. The host-import regression has a bounded 15-second transform timeout for parallel suite load; invitation-access assertions remain unchanged.

Browser evidence uses synthetic accounts: [student request](images/parent-payment-student.png) and [parent approval](images/parent-payment-parent.png).

After integrating reminders and teacher splits on 26 December 2026, the focused
parent API/RPC/database, reminder database, teacher database/UI, shared expense
UI and member-export suites passed all 54 tests across eight files. The parent
database fixture resets `expense_payment_reminders` together with its ledger
tables before seeding each case. PostgreSQL otherwise rejects `TRUNCATE` because
the reminder table has a foreign key to a ledger being reset. Include new
dependent tables in the same reset when later migrations extend this fixture.
