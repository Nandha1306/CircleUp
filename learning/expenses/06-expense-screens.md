# Expense screens

[README](README.md) · [Previous](05-group-currency-integration.md) · [Next](08-policy-administration.md) (lesson 07 belongs to the separate publisher change)

## What changed

The group screen can open a shared expense area for signed-in members. Web and mobile supply their controls and service origin. The area reads balances, expense pages and payment history from Expenses. It lets members add expenses, record payments and confirm payments they received.

| Before | Now |
| --- | --- |
| Group currency and ledger endpoints existed. | The group screen displays the ledger and submits validated requests. |
| Payment confirmation required a known payment ID. | Recipients can find pending payments in history and confirm receipt. |

The backend remains responsible for access checks and calculating balances. A recorded payment stays pending until the recipient confirms it.

## Currency and input

[form.ts](../../packages/expenses-ui/form.ts) reads the standard currency precision from the platform. The currency comes from the balances response.

```ts
export function currencyMinor(value: string, currency: string, allowZero = false): string | undefined {
  const scale = currencyScale(currency);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > scale || match[1].length > 18) return undefined;
  const digits = (match[1] + (match[2] ?? '').padEnd(scale, '0')).replace(/^0+(?=[0-9])/, '');
  return minorUnits(digits, allowZero);
}
```

The regular expression separates the whole and fractional digits. The question mark after a group makes that part optional. For GBP, `10.01` becomes the string `1001`. For JPY, `12` stays `12`. For KWD, `1.005` becomes `1005`. Extra fractional digits are rejected. Keeping digits as strings avoids rounding large amounts in JavaScript.

The same file builds equal, fixed and percentage splits. Fixed shares must sum to the total. Percentage entries become integer basis points, so 33.33% becomes 3333 and all shares must sum to 10000.

## Requests and retries

[api.ts](../../packages/expenses-ui/api.ts) attaches the member token and passes cancellation to the request. It checks the session again before returning a response. [controller.ts](../../packages/expenses-ui/controller.ts) owns requests for one group.

```ts
const fingerprint = kind + JSON.stringify(input);
const key = this.pending.get(fingerprint) ?? this.newKey();
this.pending.set(fingerprint, key);
this.writing = true;
```

A fingerprint here is the request kind followed by its JSON text. The double question marks select a new key only when no key is stored. If a network failure leaves the result uncertain, retrying the same details reuses the key. The server can then return the original result. The controller blocks overlapping writes and refreshes the screen after a successful request.

## Verification and limits

Run `pnpm exec vitest run tests/expense-ui.test.ts` from the repository root. The tests cover currency precision, split validation, stale reads, retry keys, pagination and confirmation requests. The UI uses the platform's currency data and displays member IDs in shortened form when names are unavailable. Live browser and device acceptance still requires the running services and a signed-in group.

Exercise: change a fixed share from GBP 5.01 to GBP 5.02 while keeping the total at GBP 10.01. Explain which validation stops submission.

## Local setup and rollout

Apply the Expenses migration before using payment history.

```sh
pnpm expenses:migrate
pnpm gateway:setup
```

The first command applies pending SQL files, including
`003_settlement_history.sql`. That migration adds an index for group payment history.
The second regenerates local gateway routes from the OpenAPI contract. Restart the
gateway and the Expenses service with the updated configuration before checking
the member flow.

Deploy the updated Expenses service before the updated member app. Existing
expense and settlement operations remain compatible. The new screen also needs
`GET /v1/groups/{groupId}/settlements`, so an older Expenses deployment cannot
serve the complete screen. Pavi's Groups service is unchanged by this task.

## Payment history on the server

[settlements.ts](../../services/expenses/src/settlements.ts) checks the expense
policy and stored ledger currency in a repeatable-read transaction. This gives
the queries one consistent database snapshot. The route first authenticates the
caller and checks current membership through Groups, as other expense routes do.

```sql
SELECT id,from_user_id,to_user_id,amount_minor,status,created_at
  FROM expense_settlements WHERE group_id=$1
  AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
  ORDER BY created_at DESC,id DESC LIMIT $4
```

The `$1` to `$4` placeholders receive values separately from SQL, so input cannot
become executable SQL. The first page has no timestamp. Later pages compare both
the creation time and ID; the ID resolves ties when two payments have the same
time. Reading one extra row tells the server whether to return a next cursor.
That cursor contains the group and a `settlements` marker. It is an encoded
position, not a credential: the server validates it and checks membership on
every request. Other groups' cursors and malformed cursors are rejected.

Only the public settlement fields are returned. Idempotency keys and internal
fingerprints stay on the server. The API returns both pending and confirmed
records. A confirmation button appears for a pending payment's recipient, and
the existing confirmation endpoint independently enforces that rule.

## Browser smoke test

```sh
node tests/acceptance/expenses-browser.mjs
```

This starts an isolated HTTP fixture and headless Chrome, then exercises the
actual shared React screen: all three split modes, decimal conversion, recording
a payment, switching accounts, recipient confirmation, unavailable/retry states
and a 390-pixel viewport. The fixture's identities and responses are synthetic;
this verifies screen behavior, not real login or gateway acceptance. Separately,
the PostgreSQL settlement tests and real Groups RPC integration tests verify the
history route, access checks, pagination and confirmation against real storage.
Deployment and live gateway/phone acceptance remain pending.

Verified locally on 23 December 2026 on `feat/cu-119-expense-screens`:

- `pnpm check`: lint, root/mobile types, contracts and server/web/admin builds
  passed; after integrating release `e76b07f`, 415 tests passed and 141 skipped.
  The skipped suites require additional
  integration infrastructure; they are not acceptance evidence.
- The check included 16 expense UI tests, 9 settlement database tests and 4 real
  Groups RPC integration tests. The new history route was verified in both
  database and real membership integration tests.
- `node tests/acceptance/expenses-browser.mjs`: headless Chrome component smoke
  passed with synthetic HTTP responses at phone viewport width.

No staging deployment, real-phone run, peer approval or merge is claimed.
