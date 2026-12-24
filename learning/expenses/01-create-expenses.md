# 01 · Create and list expenses

[Expenses index](README.md) · [Next](02-service-wiring.md)

Before this change, the contract described expenses without a service to store them. The new flow verifies the caller, checks current group membership, allocates the amount, then saves the expense, shares and event together. Listing verifies membership again and returns one page.

## Read the amount

In [split.ts](../../services/expenses/src/split.ts), a string is checked before converting it to a JavaScript `bigint`.

```ts
function amount(value: unknown, allowZero: boolean): bigint {
  if (typeof value !== 'string' || !(allowZero ? nonnegative : positive).test(value)) invalid();
  return BigInt(value);
}
```

`unknown` means the value has not been checked yet. `typeof` checks the input type. The question mark selects the zero-allowed pattern when `allowZero` is true. `BigInt` keeps whole numbers exact, including values beyond the safe integer range of `number`. The API returns decimal strings because JSON cannot encode a bigint directly.

## Divide the total

```ts
const numerator = mode === 'fixed' ? row.weight : total * row.weight;
const divisor = mode === 'fixed' ? 1n : weightTotal;
return { ...row, amount: numerator / divisor, remainder: numerator % divisor };
```

The `n` suffix marks a bigint literal. Bigint division discards the fractional part and `%` gives the remainder. The spread syntax copies the row fields into the returned object. For an equal split of 1001 between two users, each initially receives 500. The first normalized UUID receives the remaining unit. Percent splits rank fractional remainders first, then UUIDs. A zero percentage receives no remainder. Fixed shares must already equal the total.

## Verify access and save

In [routes.ts](../../services/expenses/src/routes.ts), `memberFor(request)` retrieves the identity established by the shared token and session verifier. The service checks the caller, payer and each participant through Groups. It checks again on retries and reads. An active role, available group features and an authoritative three-letter currency are required. Missing currency fails closed. The merged Groups contract supplies stored currency, as verified locally in [lesson 05](05-group-currency-integration.md).

In [repository.ts](../../services/expenses/src/repository.ts), the ledger row serializes writes for a group.

```ts
await client.query(
  'SELECT currency FROM expense_ledgers WHERE group_id=$1 FOR UPDATE', [groupId],
);
```

`await` pauses this function until PostgreSQL finishes. `$1` is a parameter supplied separately from the SQL text. `FOR UPDATE` locks the selected row until the transaction ends. The service then checks the idempotency key and fingerprint. Matching retries return the saved expense. A changed request returns 409. The transaction also writes the outbox event, and a deferred database constraint checks the share total at commit.

## Read a page

The list query orders by creation time and ID. Its cursor carries the last position and group ID. A cursor for another group is rejected. The SQL always filters by the authorized group.

## Practice

Run `pnpm expenses:test` with Node 24. Set `EXPENSES_TEST_URL` to a disposable PostgreSQL database to run the database tests. The tests create and remove their own schema. Without a URL those tests are skipped. Try changing the equal-split example to 1002 and predict the two shares.

On 23 December 2026, `pnpm expenses:test` passed 13 tests with the disposable PostgreSQL database configured. Eight tests exercised HTTP handlers and PostgreSQL with explicit test identities and membership responses. This does not verify deployed token verification or the Groups RPC.

The global policy keeps its enabled flag. [Lesson 08](08-policy-administration.md) adds scoped overrides and admin read/update endpoints. Balances and settlement confirmation are implemented in lesson 04. Events are stored transactionally in the outbox; deploying the separate publisher is required for stream delivery.

The Groups currency extension has since merged. Local integration is covered
in [lesson 05](05-group-currency-integration.md). Browser and phone testing
remains deferred to the Stage B integration phase at Mohan's request.
Deployed acceptance remains pending.

The readiness check verifies that an unconfigured Expenses service returns
503. Current verification for the combined API and settlement increment is
recorded in [lesson 04](04-balances-and-settlements.md).

[Expenses index](README.md) · [Next](02-service-wiring.md)
