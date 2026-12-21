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
