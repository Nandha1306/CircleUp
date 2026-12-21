# 2. Albums in the existing member workspace

[Index](README.md) · [Previous](01-release-integration.md) · Next: none

Before: Albums and Inbox used the browser helper while connected Groups used MemberSession. After: production/member/gateway modes mount one connected member workspace. It binds the owning MemberSession before Albums or Inbox can request data. The synthetic album walkthrough remains development-only.

The [browser session helper](../../packages/browser/api.ts) exposes an asynchronous credential provider:

```ts
export async function memberAccessToken(): Promise<string> {
  return memberSession ? memberSession.access() : accessToken();
}
```

`Promise<string>` describes an eventual token. `await` inside the caller allows the shared login to refresh once for concurrent requests. The condition selects the connected MemberSession when bound; standalone shells retain their established helper. Albums receives this provider rather than caching credentials. See the [integration walkthrough](../tasks/05-integration.md) for binding/cleanup and executed checks.

[MemberAlbums](../../apps/web/features/MemberAlbums.tsx) lists the member's groups through the existing browser API, then mounts the shared Album component for the selected group. A React `key` tied to the group ID replaces the component when the selection changes, triggering its cleanup. Leaving Albums also unmounts it, aborting its requests and revoking preview object URLs. Album styles are scoped to `.media-albums`, so the new page does not change the existing sign-in and Inbox layout.

On mobile, group loading and photo requests can both need a refreshed session. [The controller](../../apps/mobile/features/auth/controller.ts) shares a pending refresh for the same session:

```ts
if (this.renewal?.current === current) return this.renewal.promise;
```

`?.` reads a property only when the object exists. `===` compares the exact session object, not just its text fields. A `Promise` represents the refresh result that has not arrived yet. Sharing it prevents two requests from consuming the same rotating refresh credential. Existing revision checks still reject a late response after logout. The explicit development Groups demo remains available on mobile.

Regression tests cover browser expiry/logout, inactive Albums cleanup and concurrent mobile group/photo refresh. Hosted CI runs `pnpm check` and the Media PostgreSQL suites, including album pagination, approved-only content and membership removal during a read. Native device, RustFS runtime and deployed service acceptance remain pending; the author demo does not establish those results.
