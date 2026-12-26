# 11 · Teacher splits

Previous: [10. Payment reminders](10-payment-reminders.md) · [Index](README.md) · Next: [12. Parent payment requests](12-parent-payment-requests.md)

## Before and after

Ordinary expenses already record exact shares and publish an expense event. A teacher can now select joined students in a school group and split a cost equally or by fixed amounts. The saved result appears in the ordinary expense history.

## Authorization and saving

[routes.ts](../../services/expenses/src/routes.ts) first checks the signed-in member, then asks Groups for a current school expense context. Both checks run again on a retry.

```ts
if (input.split.mode === 'percent') throw new ExpenseError(400, 'INVALID_SPLIT_MODE');
const { actor, studentIds } = await schoolContext(groupId, actorId);
if (shares.some(share => !studentIds.has(share.userId))) {
  throw new ExpenseError(403, 'TEACHER_SPLIT_STUDENT_DENIED');
}
```

`some` tests whether any selected share belongs to someone outside the current roster. The existing split parser computes integer minor-unit shares, including deterministic leftover units for equal splits. Fixed shares must sum to the total.

The existing `createExpense` transaction locks the group ledger, saves the expense and shares, and writes the outbox event. Its fingerprint includes the teacher operation so a key used for an ordinary expense cannot replay as a teacher split. An uncertain retry keeps the same key.

## Screen

[TeacherSplit.tsx](../../packages/expenses-ui/TeacherSplit.tsx) opens from Classes or the shared Expenses screen. Expenses quietly checks the context to decide whether to show the control. Opening the form fetches the current roster again. After a reload, the form removes selections for students who have left. Session and screen changes cancel pending requests.

```ts
setDraft(previous => reconcileStudents(previous, result.students));
```

[reconcileStudents](../../packages/expenses-ui/teacher-split-state.ts) uses a `Set` for quick membership checks. `Object.entries` turns the draft into ID/value pairs, and `Object.fromEntries` builds the filtered draft.

`SplitAttempts` keeps a key for each submitted payload. Its `failed` method removes the key only for a definitive refusal. A timeout, rate limit or server error leaves the key available for the next attempt. After success, `completed` removes it so a later new split receives a new key.

## Verify

Run `pnpm exec vitest run tests/teacher-splits-db.test.ts tests/groups-membership-mtls.test.ts` with the disposable PostgreSQL fixture. The database test covers equal and fixed amounts, concurrent retries, ordinary-key conflicts, revoked teachers and departed students. The gateway exposes the two operations through the existing Expenses service on port 8108.

## Recorded verification

On 26 December 2026, `pnpm check` passed lint, server/mobile TypeScript checks,
contracts (104 paths and 29 event examples), the available test suite
(685 passed, 266 optional-fixture tests skipped), and server/web/admin builds.
The separate fixture-enabled regression run passed all 71 tests across 14
files, including teacher splits, the private mTLS boundary, Classes and expense
policy browser tests. That run had no skips.

With `APP_US_034_ACCEPTANCE=1` and `NODE_ENV=test`, `pnpm local:up` runs
[teacher-splits-live.ts](../../tests/acceptance/teacher-splits-live.ts) through
the actual local gateway, Identity teacher lookup, Groups RPC and Chrome.
The scenario passed equal/fixed totals, concurrent replay, rejected ordinary
groups and pending students, revoked-teacher replay denial, and both entry
points. It simulated a lost success response after a committed expense, then
verified that retry kept the same key and did not create a duplicate. The
teacher-member flow also waited for the saved expense in the ordinary history.
Run `pnpm local:down` afterwards.

Desktop screenshots use synthetic accounts. See the
[Classes confirmation](images/teacher-split-class.png) and
[teacher-member history](images/teacher-split-member.png).

Both Groups and Expenses Docker images built successfully. The Android
JavaScript bundle exported successfully (4.3 MB). Physical-phone acceptance
is deferred. Deploy the updated Groups RPC/protobuf before the Expenses
teacher endpoints, configure the allowed Expenses workload fingerprint as
described in the [Groups guide](../groups/10-school-expense-context.md), and
verify the deployed teacher/student lookup separately.
