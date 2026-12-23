# 03 · Balance engine

[Previous: learning handbook](../README.md) · [Contents](README.md) · Next lesson not yet available

Source: [balances.ts](../../services/expenses/src/balances.ts)

## Before and after

Before this engine, a caller could have individual expense shares. The engine now converts saved expenses and settlements into each person's net amount and suggested transfers. The authenticated adapter checks group access, loads each row once, and supplies the group currency explicitly. The function makes no database, currency RPC, or S3 calls.

## Reading the inputs

`readonly` tells TypeScript that the function should not change the input array. Runtime checks also reject malformed values arriving from outside TypeScript.

```ts
export function calculateBalances(
  currency: string,
  expenses: readonly LedgerExpense[],
  settlements: readonly LedgerSettlement[] = [],
): Balances {
```

The empty array after the equals sign is the default when no settlements are supplied. Currency is required. IDs are checked and converted to lowercase so two spellings of one UUID cannot count twice.

## Money and signs

Money is a string of whole minor units. The engine uses `BigInt` for exact arithmetic, including values larger than JavaScript's safe integer limit.

```ts
function add(userId: string, delta: bigint): void {
  nets.set(userId, (nets.get(userId) ?? 0n) + delta);
}
```

`nets` is a `Map`, which stores one running amount for each user ID. `get`
reads the old amount and `set` saves the new one. `?? 0n` uses zero when the
user has no amount yet; the `n` suffix means a bigint rather than a number.
The return type `void` means this helper updates the map without returning a
value. These are local calculations: they do not change a stored ledger.

```ts
add(payer, total);
// Within the shares loop
add(user, -part);
```

If A pays 100 and B owes the entire share, A has +100 and B has -100. If A also has a share of 40 and B has 60, A ends with +60 and B with -60. Everyone's net adds to zero. People remain in the ledger even if they have left the group.

```ts
if (settlement.status === 'confirmed') {
  add(from, paid);
  add(to, -paid);
}
```

A confirmed payment of 60 from B to A brings both nets to zero. A pending payment has no effect. A payment of 70 reverses the remaining balances to B +10 and A -10.

## Suggested transfers

The engine sorts normalized IDs, then matches the first debtor with the first creditor. It transfers the smaller remaining amount and advances whichever side reaches zero. The sorted order makes the result repeatable. This method preserves net balances and does not guarantee the fewest possible transfers.

```ts
const payment = debtor.remaining < creditor.remaining ? debtor.remaining : creditor.remaining;
suggestedPayments.push({
  fromUserId: debtor.userId,
  toUserId: creditor.userId,
  amountMinor: payment.toString(),
});
debtor.remaining -= payment;
creditor.remaining -= payment;
```

The `? :` expression chooses the smaller amount. `push` appends one payment
to the result array. `toString()` makes the bigint safe to encode as JSON.
Subtracting the payment settles at least one side, so the loop always moves
forward. All remaining amounts belong to new local objects; caller inputs
are not changed. With D debtors and C creditors, the loop needs at most
D + C - 1 transfers when there is any debt.

## Reject inconsistent input

Each expense must have unique participants and shares that add up to its
total. Currency must match the explicit currency argument. Separate ID sets
reject duplicate expenses and settlements, including differently cased
UUIDs. Recomputing the same ledger is safe; passing the same saved row twice
is an input error. Pending settlements are validated but do not add people
or amounts to the balance result. Confirmed payments cannot name the same
sender and recipient.

`BalanceError.code` distinguishes `INVALID_LEDGER` from `BALANCE_RANGE`.
Messages contain no input values. The HTTP adapter maps these
codes to safe responses and verifies membership before loading the ledger;
this function does not authorize a user or confirm receipt of a payment.

The contract allows up to 18 digits in a net amount. The engine checks the final nets after all entries have been added, so intermediate totals may exceed that limit and later cancel. An out-of-range final net raises a balance range error.

## Integration and verification

The authenticated adapter now loads a consistent database snapshot and calls
the engine. See the next lesson for the transaction and receipt flow.
Browser and phone acceptance remain deferred.

The focused engine test passed all 9 tests on 23 December 2026. It also
checks the OpenAPI Balances schema and payment invariants across 100 generated
ledgers. See the next lesson for database verification.

[Previous](02-service-wiring.md) · [Contents](README.md) · [Next](04-balances-and-settlements.md)
