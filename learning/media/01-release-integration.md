# 1. Integrating Media with release

[Index](README.md) · Previous: none · Next: none

Before: Media and the existing release services had separate dependency and readiness test changes. After: the combined project retains both sets of dependencies and checks each service's readiness contract.

In [the service test](../../tests/service.test.ts), Identity and Media require configured providers:

```ts
['identity', 'media'].includes(name) && url === '/readyz' ? 503 : 200
```

`includes(name)` checks whether the service name belongs to the array. `&&` requires both conditions to hold. The conditional expression returns 503 when providers are missing; otherwise it returns 200. For example, Media's `/healthz` returns 200, but `/readyz` returns 503 without its database. Groups and Location have a separate earlier assertion for their unavailable response shape. Liveness means the process can respond; readiness means its required providers are available.

The root manifest retains Media's runtime `pg` dependency and release's Valkey client. The lockfile lists `pg` once in root runtime dependencies, so frozen installation agrees with the manifest. Service-specific dependencies remain in their own workspace entries.

Run `pnpm check` to verify the combined build and tests. Database acceptance additionally requires the configured PostgreSQL fixture and `pnpm media:test:db`; ordinary CI does not establish production provider interoperability.
