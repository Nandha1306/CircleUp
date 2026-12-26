# 2. Reading the code

Previous: [Big picture](01-big-picture.md) · [Index](README.md) · Next: [Security](03-security.md)

Learn these patterns once and you can read most files in the project.

## TypeScript

| Code | Read it as |
| --- | --- |
| `const x = 5` | A name that cannot point to a different value later |
| `type Tls = { caPath: string }` | The shape an object must have |
| `mode: 'audio' \| 'video'` | Only one of these two values |
| `userId?: string` | This field may be missing |
| `async` / `await` | Wait for slow work, such as a database, without blocking other users |
| `Promise<Actor>` | An `Actor` that will arrive later |
| `a?.b` | Read `b` only if `a` exists |
| `a ?? b` | Use `b` if `a` is null or undefined |
| `ok ? x : y` | If ok, x; otherwise y |
| `!!value` | Turn a value into true or false |
| `{ ...row, name }` | Copy `row`, then set `name` |
| `const { groupId } = input` | Take `groupId` out of `input` |
| `x as Actor` | Tell the compiler to treat x as an Actor; nothing is checked at run time |
| `value!` | Tell the compiler this is not null; nothing is checked at run time |
| `10n`, `BigInt(...)` | Whole number of any size, used for money |
| `/^[A-Z]{3}$/.test(x)` | Does x match exactly three capital letters? |

**Common trap:** types disappear when the code runs. That is why the code still checks real input with regular expressions and `typeof`.

## A class with a constructor

From [tickets.ts](../../services/realtime/src/tickets.ts):

```ts
export class TicketService {
  constructor(
    private readonly storage: TicketStorage,
    private readonly revoked: (sessionId: string) => Promise<boolean>,
    private readonly lifetimeMs = 30_000,
  ) {
```

- `private readonly storage` saves the argument on the object. Outside code cannot use it, and it cannot be replaced.
- `= 30_000` is a default. The underscore only makes the number easier to read.
- The storage is passed in instead of created inside, so tests can pass a fake. This is **dependency injection**.

## Fastify

From [events/routes.ts](../../services/events/src/routes.ts):

```ts
app.get(item, async request => {
  const { groupId, eventId } = await authorize(request);
  return repository.get(groupId, eventId);
});
```

- `app.get(path, handler)` means: for a GET on this path, run this function.
- `item` is `/v1/groups/:groupId/events/:eventId`. The parts with `:` become `request.params`.
- Returning an object sends it as JSON.

A **hook** runs around every request. In [requests.ts:79](../../packages/member-auth/requests.ts#L79), a hook checks the JWT before the route handler runs, so no single route can forget it.

| Status | Meaning in our API |
| --- | --- |
| 201 / 202 / 204 | Created / accepted, still working / done, no body |
| 400 | The input is wrong |
| 401 | We do not know who you are |
| 403 | We know you, but you may not do this |
| 404 | Not found |
| 409 | Conflicts with the current state, such as a call already active |
| 503 | Something we depend on is unavailable |

## The database transaction

You will see this in every service. This one is from [joining.ts:27](../../services/groups/src/joining.ts#L27-L43):

```ts
const db = await getPool().connect();
try {
  await db.query('BEGIN');
  const result = await fn(db);
  await db.query('COMMIT');
  return result;
} catch (error) {
  await db.query('ROLLBACK');
  throw error;
} finally {
  db.release();
}
```

- `connect()` borrows one connection from a **pool** of open connections.
- `BEGIN` starts a transaction. `COMMIT` saves all of it. `ROLLBACK` undoes all of it.
- `finally` always runs. Without `release()`, connections would run out and the service would stop answering.

## SQL patterns

| SQL | Purpose |
| --- | --- |
| `WHERE id=$1` | `$1` is sent separately from the SQL, which prevents **SQL injection** |
| `SELECT ... FOR UPDATE` | Lock this row until the transaction ends |
| `FOR UPDATE SKIP LOCKED` | Take rows that no other worker has locked |
| `ON CONFLICT DO NOTHING` | Ignore a duplicate instead of failing |
| `ON CONFLICT ... DO UPDATE` | Insert, or update if it already exists ("upsert") |
| `pg_advisory_xact_lock(hashtext($1))` | Lock a name when there is no row to lock yet |
| `CREATE UNIQUE INDEX ... WHERE` | Unique only among the rows that match |
| `RETURNING *` | Give back the changed row |

## Two people take the last seat

This is a **race condition**. From [joining.ts:46](../../services/groups/src/joining.ts#L46-L54):

```ts
const { rows: [group] } = await db.query('SELECT * FROM groups WHERE id=$1 FOR UPDATE', [id]);
```

Suppose a group has 19 of 20 members and two people accept together. Without the lock, both count 19 and both join, making 21. With the lock, the second waits, counts 20 and gets a 409.

## Idempotency: pressing the button twice

The network drops after "add expense" is saved. The app retries. We must not save it twice.

From [expenses/repository.ts:109](../../services/expenses/src/repository.ts#L109-L131):

```ts
const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
...
if (existing) {
  if (existing.fingerprint !== fingerprint) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
  const [result] = await views(client, [existing]);
  await client.query('COMMIT');
  return result;
}
```

- The app sends an `Idempotency-Key` and repeats the same key on a retry.
- Same key and same content: return the first result.
- Same key but different content: refuse with 409, because something is wrong.

## Cursor pagination

From [expenses/repository.ts:233](../../services/expenses/src/repository.ts#L233-L247):

```sql
AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
ORDER BY created_at DESC,id DESC LIMIT $4
```

- The cursor remembers the last item seen. The next page starts after it.
- We ask for `limit + 1` rows. If the extra one exists, there is another page.
- Page numbers (`OFFSET`) can repeat or skip items when new rows arrive. A cursor does not.
