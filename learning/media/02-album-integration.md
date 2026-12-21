# 2. Albums in the existing member workspace

[Index](README.md) · [Previous](01-release-integration.md) · Next: none

Before: A05 supplied a separate web login and album screen. After: the normal member workspace keeps sign-in, registration, Inbox and development Groups navigation, and adds Albums. The standalone synthetic album walkthrough is available only through Vite's development `album` mode. Its screenshots remain author evidence for that demonstration, rather than evidence for the integrated workspace.

The [browser session helper](../../packages/browser/api.ts) exposes the current in-memory bearer token:

```ts
export function accessToken(): string {
  if (!session || session.until <= Date.now()) {
    clearSession();
    throw new HttpError(401);
  }
  return session.token;
}
```

`: string` declares that a successful call returns text. The `if` rejects a missing or expired session before returning its token. `clearSession()` also tells the existing sign-in shell to remove protected screens. The Albums client uses this helper on every request, so rotating the browser session does not leave a cached old credential in Albums. It does not store tokens or use mobile refresh credentials in the ordinary browser flow.

[MemberAlbums](../../apps/web/features/MemberAlbums.tsx) lists the member's groups through the existing browser API, then mounts the shared Album component for the selected group. A React `key` tied to the group ID replaces the component when the selection changes, triggering its cleanup. Leaving Albums also unmounts it, aborting its requests and revoking preview object URLs. Album styles are scoped to `.media-albums`, so the new page does not change the existing sign-in and Inbox layout.

On mobile, group loading and photo requests can both need a refreshed session. [The controller](../../apps/mobile/features/auth/controller.ts) shares a pending refresh for the same session:

```ts
if (this.renewal?.current === current) return this.renewal.promise;
```

`?.` reads a property only when the object exists. `===` compares the exact session object, not just its text fields. A `Promise` represents the refresh result that has not arrived yet. Sharing it prevents two requests from consuming the same rotating refresh credential. Existing revision checks still reject a late response after logout. The explicit development Groups demo remains available on mobile.

Regression tests cover browser expiry/logout, inactive Albums cleanup and concurrent mobile group/photo refresh. Hosted CI runs `pnpm check` and the Media PostgreSQL suites, including album pagination, approved-only content and membership removal during a read. Native device, RustFS runtime and deployed service acceptance remain pending; the author demo does not establish those results.
