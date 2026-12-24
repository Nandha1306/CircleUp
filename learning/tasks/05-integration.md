# 05 · Integrated release flow and evidence

[Task index](README.md) | [Previous · Niviya](04-niviya.md) | [Next · Run locally](06-local-runtime.md)

## Before and after

| Boundary | Before | Implemented on this integration branch |
| --- | --- | --- |
| Web entry | Normal shell and separate realtime member demo | Production, member and gateway modes use the connected member workspace |
| Mobile session | Normal auth/album/location shell and separate Groups login | Gateway mode exposes group management using an adapter to the existing LoginController |
| Web session | Groups used MemberSession; Albums/Inbox used another in-memory store | Groups, realtime, Albums and Inbox use the same MemberSession |
| Relative API calls | Member mode used the mock proxy | Member/gateway modes use verified HTTPS and WebSocket proxying to APISIX |
| Media authorization | Only synthetic demo adapters wired into server startup | Shared verified request principal, live session status, private Groups membership and scoped Media admin grants |
| Upload lifecycle | Upload onRequest check had no verified member principal | Media authenticates in an earlier global onRequest hook before buffering bytes |
| Notifications | Separate token configuration and local principal | MEMBER_JWT configuration selects the shared verifier and live session-status check |
| Admin MFA | Browser expected an obsolete challenge endpoint | OTP establishes a member session; dedicated admin/session MFA returns short-lived elevation |
| Admin origin | One trusted member browser origin | An optional exact admin origin is configured separately; no wildcard |
| Visual shell | Separate blue/green demo styles | Web sidebar, beige/black panels and mobile auth palette follow inspected prototype references |

## Trace one concrete journey

1. A new member enters an email, OTP and profile. Identity checks the code and age policy, stores the account/session and returns an access credential. The browser refresh credential remains in an HttpOnly cookie.
2. MemberWorkspace binds that MemberSession before mounting protected pages. My circles calls Groups; the server independently verifies the credential and checks live session status through private Identity RPC.
3. Creating a group adds the owner. Invitations add two more real members in the integration test. Groups answers membership over mTLS gRPC; its minimum-size rule controls feature availability.
4. An operator-provisioned admin completes real OTP/session and authenticator MFA. A Media-scoped grant permits the policy activation. Uploads start disabled; startup does not silently enable them or reset stored limits.
5. The member reserves image quota, sends image bytes using the reservation upload token and completes the upload. The worker validates the image and writes approved derivatives. Download authorization checks current membership again.
6. The same member opens Notifications without a second login. Logging out revokes the Identity session. Media and Notifications reject the previously valid access credential through the live status check.

The automated cross-service test uses actual Identity, Groups, Location, Realtime, Media and Notifications implementations, PostgreSQL, Valkey, mTLS gRPC, APISIX HTTPS and a real browser. Email delivery uses the guarded fake mailbox; image object storage uses a private temporary filesystem. The image processor is invoked directly in this particular journey, so this test does not prove a deployed asynchronous image queue.

## The shared browser bridge

From [api.ts](../../packages/browser/api.ts):

```ts
export async function memberAccessToken(): Promise<string> {
  return memberSession ? memberSession.access() : accessToken();
}
```

`: Promise<string>` means the token may require asynchronous refresh. The conditional uses the connected login when one is bound. Otherwise existing standalone/mock/admin sessions keep their original helper. Calling access() for each request lets the login owner serialize concurrent refreshes rather than caching an old token in Albums.

From [RealtimeMemberApp.tsx](../../apps/web/RealtimeMemberApp.tsx):

```ts
  useEffect(() => {
    const release = bindMemberSession(session);
    setReady(true);
    return release;
  }, [session]);
```

React runs this effect when the session instance is mounted or changes. Binding happens before ready becomes true and child pages mount; otherwise Albums could request a token before the shared login exists. Returning release disconnects this binding when the account workspace unmounts. Its identity check prevents an old cleanup from detaching a newer binding. The API also discards a late response after its connected login was disposed.

## Authentication before an upload body

From [Media routes](../../services/media/src/routes.ts):

```ts
  // Upload authorization must exist before the upload route buffers image bytes.
  if (memberMode()) installMembers(app, 'onRequest');
```

Fastify executes this global hook before the route's onRequest upload check. The shared verifier first establishes the request principal and checks revocation. Media's adapter reads memberFor(request) or adminFor(request), not caller-supplied user headers. Membership then comes from Groups. Administrative policy edits additionally call requirePolicyAdmin(request, 'media', scope).

## Run the checks

Requirements: Node 24, pnpm 10.28.2, Docker and a browser runtime. On Windows the acceptance test uses installed Google Chrome. On Linux install the test browser with `pnpm exec playwright-core install chromium` before browser acceptance.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm integration:verify
```

The integration runner starts a separate loopback-only Compose project, circleup-release-e2e, on PostgreSQL 35433 and Valkey 36379. It creates only its fixed test databases. It does not load ordinary application .env files or mutate the existing development stack. Local test credentials in its Compose file belong only to these disposable fixtures.

Expected: actual producer/replay tests, actual revocation/MFA tests and the release member/gateway/browser journey pass. The opt-in flags enable these suites; ordinary pnpm check skips database/browser journeys. Use `INTEGRATION_BROWSER=0` only for backend-only checks and record that browser acceptance was skipped. PowerShell syntax is `$env:INTEGRATION_BROWSER='0'` before running the command.

The runner preserves test databases between runs. Media's test migration ledger avoids replaying applied migrations. Stop its containers without removing volumes:

```sh
docker compose -f tests/integration/compose.yaml down
```

If ports are occupied, identify the owner before changing ports; never point this runner at an ordinary database. A TLS fixture flag permits plaintext Valkey only on non-production loopback. Production TLS checks remain enabled. Certificate validation failures should be fixed through the configured CA, not by disabling validation.

## Service migration and configuration

No existing business table or migration is rewritten by this integration. Existing numbered migrations must be applied before starting providers. Media now uses MEMBER_JWT_PUBLIC_KEY_FILE, MEMBER_JWT_ISSUER, MEMBER_JWT_AUDIENCE, MEMBER_JWT_KEY_ID and the live Identity session-status configuration. It additionally requires the existing Media Groups mTLS peer configuration. See [Media configuration](../../services/media/config.example.env).

Choose real member mode or MEDIA_DEMO_MODE, never both. Deployed connected Media requires private object storage and event delivery; the private filesystem belongs to explicit local development. The image worker must share the configured storage and database with Media.

Set IDENTITY_ADMIN_WEB_ORIGIN to the exact HTTPS admin app origin, for example https://localhost:5174. Member and admin Vite gateway modes both use HTTPS so secure cookies can work. This allowlist authorizes browser transport only; it does not grant admin permissions. Configure each domain's existing policy grants independently.

## Verification and limits

Final `pnpm check` passed lint, TypeScript checks, 61 contract paths/22 event examples, 288 tests and both production web/admin builds. Its 108 opt-in cases were skipped in that command. The dedicated `pnpm integration:verify` run passed 11 integration tests with one older standalone browser case skipped; the replacement connected-gateway browser case ran and passed. Teardown completed successfully on the final isolated rerun. These tests include the normal mobile LoginController, its shared feature adapter, actual group authorization and logout denial.

The focused browser/mobile ownership checks passed 34 tests. Local email and filesystem storage remain explicit fixtures; none of these results claim deployed email, a physical Android build or complete visual parity.

Observed prototype mapping: the node 2:714 link is desktop web; node 4:93 is mobile welcome. See [the UI reference](../clients/ui-baseline.md). The integrated web shell follows observed colors/navigation/panels; this is not a claim that every detailed Figma frame is reproduced. The existing map and group controls are reused. The Live location page currently uses the shared Groups/map flow so membership selection remains authoritative.

Production email delivery, deployed private storage/queue providers, physical Android background-permission behavior and full pixel-by-pixel UI parity are not established by these local tests. The admin Identity-policy and aggregate audit UI also have no matching implemented handlers in this release snapshot; their mock screens must not be reported as real backend integration. Those require feature work or explicitly reduced release scope, rather than merely wiring the existing endpoints.

## Extend and explain it

To add a member page, pass the existing session instead of introducing another token store. To add a protected service, use its owning authorization adapter and live session-status boundary. To change navigation labels, retain stable internal page keys and update unmount behavior for pages that own background work.

Exercise: explain why a valid credential can still receive 403 for disabled Media, 404 for another group's album, or 401 after logout. Interview question: why does a successful HTTP test with injected fixtures not prove an SMTP provider or Android background task works?

## Mobile uses its existing login owner

[controllerMemberSession](../../apps/mobile/features/shell/member-session.ts) reads display labels from the controller's current credential and returns only the small identity/access contract needed by Groups and Location. `Pick<MemberSession, 'identity' | 'access'>` is a TypeScript utility type: it selects those two public members, without requiring a second instance of the login class or its private refresh state.

```ts
  const identity = readMemberIdentity(await controller.accessToken());
```

`await` allows the existing controller to renew its credential first. The decoded identity is a display label, not a permission decision; every backend still verifies the credential. The adapter's access method calls controller.accessToken() for each request, checks cancellation and never saves another refresh credential. After logout, the same adapter cannot obtain a token because its owning controller has cleared the session.

The normal [LoginShell](../../apps/mobile/features/auth/LoginShell.tsx) receives the connected Groups component through a navigation slot in gateway mode. Its existing album and background-location slots remain available. Leaving group management unmounts its effects and reloads the shell's group list. The native controls are shared with the earlier standalone realtime screen. This is implementation and controller/transport verification, not proof of an installed Android build.

## Changed source map

| Area | Main changed files and purpose |
| --- | --- |
| Web entry and design | [src.tsx](../../apps/web/src.tsx), [RealtimeMemberApp.tsx](../../apps/web/RealtimeMemberApp.tsx), [member.css](../../apps/web/member.css), [MemberAlbums.tsx](../../apps/web/features/MemberAlbums.tsx): connected entry, prototype-based shell and shared album credential provider |
| Browser state/navigation | [api.ts](../../packages/browser/api.ts), [Shell.tsx](../../packages/browser/Shell.tsx), [Workspace.tsx](../../packages/browser/Workspace.tsx): member binding, dedicated MFA, labels and background-work cleanup |
| Native shell | [App.tsx](../../apps/mobile/App.tsx), [LoginShell.tsx](../../apps/mobile/features/auth/LoginShell.tsx), [ConnectedGroups.tsx](../../apps/mobile/features/shell/ConnectedGroups.tsx), [member-session.ts](../../apps/mobile/features/shell/member-session.ts), [MemberControls.tsx](../../apps/mobile/MemberControls.tsx), [RealtimeMemberApp.tsx](../../apps/mobile/RealtimeMemberApp.tsx): one normal login and shared controls |
| Shared feature contracts | [session.ts](../../packages/member-ui/session.ts), [Groups.tsx](../../packages/groups-ui/Groups.tsx), [Location.tsx](../../packages/location-ui/Location.tsx): small credential-access type and optional circle-card renderer |
| Native presentation | [GroupScreen.tsx](../../apps/mobile/features/shell/GroupScreen.tsx), [AlbumScreen.tsx](../../apps/mobile/features/photos/AlbumScreen.tsx), [LocationScreen.tsx](../../apps/mobile/features/location/LocationScreen.tsx): approved palette |
| Identity/admin transport | [bootstrap.ts](../../services/identity/src/bootstrap.ts), [routes.ts](../../services/identity/src/routes.ts), [transport.ts](../../services/identity/src/sessions/transport.ts), [admin.ts](../../packages/member-auth/admin.ts), [requests.ts](../../packages/member-auth/requests.ts): exact admin origin, Media grants and selectable authentication hook phase |
| Media/Notifications | [Media startup](../../services/media/src/server.ts), [Media access contract](../../services/media/src/access.ts), [verified member adapter](../../services/media/src/member-access.ts), [Media routes](../../services/media/src/routes.ts), [Notifications routes](../../services/notifications/src/routes.ts): real session and policy integration |
| Configuration and proof | Web/admin Vite configs, Identity/Media configuration examples, root package script, [verification runner](../../scripts/verify-release.mjs), [isolated Compose](../../tests/integration/compose.yaml), [cross-service tests](../../tests/release-member-integration.test.ts), existing browser/member-provider test helpers and new origin/mobile-bridge tests |
| Learning | Root/task/client indexes, four owner walkthroughs and affected browser/media/mobile lessons and operational READMEs |

The runtime integration is delivered through [PR #35](https://github.com/Nandha1306/CircleUp/pull/35) to release. This is local integration evidence, not a production deployment. Existing unrelated working-tree changes were preserved.

### 22 December release verification

After merging the latest release into the candidate, lint, root/mobile types and contracts passed. On Node 24.24.0, the maintained suite passed 296 tests with 109 opt-in skips; server/web/admin builds passed. The dedicated integration runner passed 11 tests with one older standalone browser case skipped; the connected gateway browser case ran.

The first sandbox run could not create certificate/filesystem fixtures and hit worker-contention timeouts. Rerunning with filesystem access and two workers passed without changing business code. Integration acceptance then exposed a shutdown-order issue: Vite could wait for proxy connections while APISIX was still running. The test now closes the browser, stops its disposable gateway, then awaits Vite before closing providers. All three integration suites, including cleanup, passed after this change. Keep this order when extending the fixture; increasing the timeout would leave the connection dependency unresolved.

The release snapshot ignored the whole learning directory. This integration removes that blanket ignore so the required new task guides and indexes are versioned with their code; generated .tmp files and credentials remain ignored.

The persistent manual launcher is now implemented: see [06 · Local runtime](06-local-runtime.md). The integration checker still closes its listeners after testing; use local:up to keep the apps open.
