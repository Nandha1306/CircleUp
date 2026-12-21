# 1. Integrating Media with release

[Index](README.md) · Previous: none · [Next](02-album-integration.md)

Before: Media and the existing release services had separate dependency and readiness test changes. After: the combined project retains both sets of dependencies and checks each service's readiness contract.

In [the service test](../../tests/service.test.ts), Identity and Media require configured providers:

```ts
['identity', 'media'].includes(name) && url === '/readyz' ? 503 : 200
```

`includes(name)` checks whether the service name belongs to the array. `&&` requires both conditions to hold. The conditional expression returns 503 when providers are missing; otherwise it returns 200. For example, Media's `/healthz` returns 200, but `/readyz` returns 503 without its database. Groups and Location have a separate earlier assertion for their unavailable response shape. Liveness means the process can respond; readiness means its required providers are available.

The root manifest retains Media's runtime `pg` dependency and release's Valkey client. The lockfile lists `pg` once in root runtime dependencies, so frozen installation agrees with the manifest. Service-specific dependencies remain in their own workspace entries.

Run `pnpm check` to verify the combined build and tests. Database acceptance additionally requires the configured PostgreSQL fixture and `pnpm media:test:db`; ordinary CI does not establish production provider interoperability.

## Upload integration

The upload increment retains the shared readiness callback and adds `req.headers["upload-token"]` to the logger's redaction list. Upload tokens are credentials: logging them would expose an authorization grant.

CI now runs Media's PostgreSQL tests against a dedicated disposable database after the normal checks:

```sh
node --import tsx scripts/media.ts migrate
node --import tsx scripts/media-db-tests.ts
```

`--import tsx` loads the TypeScript runner before the script. The first command applies numbered migrations; the second enables the database tests. CI sets `MEDIA_DB_TEST=1` and creates `circleup_media` using its existing temporary PostgreSQL service. This covers real quota locks, completion receipts, expiry cleanup and outbox transactions. Provider-specific RustFS, deployed Identity/Groups and device acceptance remain separate verification.

## Worker cleanup

Before the worker increment, the filesystem adapter only recognized `original` during deletion. The worker adds `approved` and `thumbnail`, so cleanup now selects the requested filename:

```ts
if (name !== basename(path) && !/^\.pending-[0-9a-f-]{36}$/.test(name)) continue;
```

`basename(path)` returns the final part of a path, such as `thumbnail`. `continue` skips sibling files. The regular expression additionally recognizes temporary staging files from interrupted writes. Rejected-photo cleanup explicitly requests all three variants before clearing its database marker. Missing files are harmless on a retry. This prevents processed files from remaining after cleanup while preserving siblings when just one variant is removed.

The regression test in [media-upload.test.ts](../../tests/media-upload.test.ts) creates all variants, deletes one, checks its siblings survive and repeats cleanup. The inherited CI database step also runs the worker suite after applying migration 004. TLS queue/container acceptance still requires its separate worker harness.

## Reservation expiry after waiting for the album lock

Niviya reported a follow-up to merged PR #2. Before this fix, a new reservation captured the time before waiting for the album lock. An album could have its entire quota reserved at that instant, then those reservations could expire while the request waited. Using the old time after the wait left their bytes allocated and incorrectly returned `QUOTA_EXCEEDED`.

After the fix, [reservations.ts](../../services/media/src/reservations.ts) reads the clock after PostgreSQL grants the row lock:

```ts
await client.query('SELECT group_id FROM media.albums WHERE group_id = $1 FOR UPDATE', [groupId]);
const lockedAt = this.now();
await this.expire(client, groupId, lockedAt);
```

`await` pauses this function until the database operation finishes. `FOR UPDATE` makes another transaction wait before changing the same album. `const lockedAt` creates a local value that will not be reassigned. `this.now()` calls the store's clock function; production uses the current date, while tests can supply a controlled clock. The earlier timestamp still checks existing idempotency receipts; the new timestamp is for fresh quota allocation after the album lock.

The order matters: lock, read time, expire old reservations and release their reserved bytes, then attempt the new allocation. For example, two 10 MB reservations fill a 20 MB quota. If both expire while the third request waits, the third must reclaim 20 MB and allocate its own 10 MB under the same transaction.

The new grant also uses this time:

```ts
const expires = new Date(lockedAt.getTime() + this.ttlMs);
```

`getTime()` returns milliseconds from the date; adding `ttlMs` gives the expiry date. TTL means time to live. Using the post-lock timestamp prevents lock waiting from shortening the new grant's intended lifetime. No schema, API or configuration migration is needed.

The regression in [media-db.test.ts](../../tests/media-db.test.ts) uses two real PostgreSQL connections. It fills the quota, holds the album lock, starts another request and checks `pg_blocking_pids` to prove that request is actually blocked. Only then does it advance the injected clock past expiry and release the lock. No timing sleep is needed. It verifies success, the fresh TTL, exactly 10 MB still reserved and both old rows marked expired with cleanup pending. Test rows are isolated and removed by the suite's existing cleanup.

On 21 December 2026, this test failed with `QUOTA_EXCEEDED` against the old implementation and passed after the fix. `pnpm media:test:db` passed 32 tests, with one separately gated test skipped. These are local PostgreSQL results, not deployed-provider or mobile acceptance.

To reproduce the targeted check in PowerShell:

```powershell
$env:MEDIA_DB_TEST='1'
node --env-file=.env.local node_modules/vitest/vitest.mjs run tests/media-db.test.ts -t 'expires while waiting'
Remove-Item Env:MEDIA_DB_TEST
```

Exercise: why would advancing the test clock before proving the request is blocked fail to reproduce this particular race? Why must expiry cleanup and quota allocation share the album lock?
