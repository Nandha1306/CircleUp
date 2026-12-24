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

## Integrating PR #34 timing evidence

Before this merge, the end-to-end workspace had connected Albums and session
cleanup. After merging PR #34 through `release`, those screens also support the
optional timing collector described in [the MO-A07 lesson](../mobile/03-image-performance-evidence.md).
The merge retains the existing shared login and the mobile download cancellation
logic; timing evidence does not replace either.

In [AlbumScreen](../../apps/mobile/features/photos/AlbumScreen.tsx), timing export
uses the same sharing state as photo export:

```ts
  async function exportTimings() {
    if (sharing) return;
    setSharing(true);
    const file = new File(Paths.cache, `circleup-image-timings-${Date.now()}.json`);
    files.current.add(file);
```

`async` allows the function to wait for the native share sheet. `if (sharing)
return` prevents another export while sharing is already active. `Paths.cache`
selects temporary application storage. Adding the file to `files.current` lets
the existing unmount cleanup remove it if the member leaves the screen. The
function's `finally` block also removes its file and releases the sharing state.
Keep this order when extending export so a temporary report cannot outlive its
screen accidentally.

Timing remains opt-in for development. Local fixture results do not prove the
sponsor's 4G target or physical-device behavior. Those acceptance boundaries
remain pending until the profile is confirmed and device trials are recorded.

Integration verification: lint, web/native TypeScript, 61 API paths and 22 event
examples, and production builds passed locally. The parallel suite reported
294 passing tests, 109 skipped tests and two service-probe failures following a
timeout. Running the service, Media timing and Media client suites together with
`--maxWorkers=1` passed all 17 tests. The first sandboxed run additionally blocked
filesystem hard links and TLS fixture setup; the unrestricted rerun cleared
those failures. These local results do not claim a full passing local suite;
the combined branch also requires its hosted CI gate.

[Previous: Release integration](01-release-integration.md) · [Media learning path](README.md) · [Next: S3 staging](03-s3-staging-iam.md)
