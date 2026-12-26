# 06 · Run the persistent local workspace

[Task index](README.md) | [Previous · Integration](05-integration.md) | [Next · Identity closeout](07-identity-closeout.md)

Before: the integration command created real providers, verified them, then closed all listeners. After: `pnpm local:up` keeps the same service composition running for manual browser use. Acceptance tests and the launcher now share [providers.ts](../../scripts/local/providers.ts), [certificates.ts](../../scripts/local/certificates.ts) and [gateway.ts](../../scripts/local/gateway.ts), so startup fixes do not create a separate test-only architecture.

The gateway helper now creates the ignored `.tmp` parent before allocating its private scratch directory. `mkdirSync(path, { recursive: true })` creates missing parent directories and succeeds when they already exist; `mkdtempSync` then creates a unique child. A fresh checkout previously failed with ENOENT before APISIX started because ignored directories are not copied by Git. This fix changes local startup only and adds no dependency.

## Start and stop

From the integration checkout, with Docker Desktop running:

```powershell
# Run from the repository root of your chosen checkout.
pnpm local:up
```

Keep that terminal open. The launcher prints LOCAL_APP_READY after all providers, demo setup and browser listeners are ready. To stop it from another terminal:

```powershell
# Run from the repository root of your chosen checkout.
pnpm local:down
```

The stop command checks the running instance identifier before stopping its process. It validates checkout ownership labels on every target before stopping exact container IDs from the recorded Compose project and gateway. It never deletes volumes or runs Compose down. A missing or legacy runtime record, mismatched instance or another checkout's label fails closed. Containers older than the labels are accepted. A graceful launcher shutdown may remove its own uniquely named gateway.

| Local link | Purpose |
| --- | --- |
| http://localhost:5175 | Developer dashboard, demo account list, local OTP inbox and development MFA code |
| http://localhost:5173 | Connected member app: circles, maps, memories and notifications |
| http://localhost:5174 | Connected admin app: Groups, Location and Media policies |

Use localhost consistently. These listeners bind only to this computer. They are not public deployment links or a native Android installation. The separate launcher uses HTTP localhost for browser development, which Chromium treats as a potentially trustworthy local origin and permits for localhost Secure cookies. Private API/gRPC calls still use verified TLS/mTLS. The ordinary HTTPS Vite configuration and production transport rules are unchanged; do not deploy this launcher.

## Real behavior and fixtures

The APIs, database changes, membership checks, token verification, MFA, APISIX routing and workers are real local implementations. PostgreSQL uses a named local-postgres volume in the isolated circleup-local-app project. Valkey uses its own loopback port. This is separate from integration-test databases and the older development gateway.

The launcher provisions three reserved demo accounts, creates their circle through actual APIs, joins members through invitations, enables Media using an actual elevated admin credential and submits a sample image. A running image consumer processes the upload through its stream. A map pin and welcome notification are synthetic demo data, not actual people/location/delivery evidence.

The OTP mailbox captures local messages instead of sending email. The dashboard deliberately shows the development authenticator code for the seeded local admin. It is a developer tool, never a product route or production recovery method. Its HTTP server checks Host, rejects cross-site fetches, binds loopback, disables caching and does not enable CORS. It exposes neither signing keys nor arbitrary files.

Keys, certificates and the demo admin secret are recreated at startup. Existing browser sessions therefore require sign-in after a restart. Certificates are short-lived local development material; restarting refreshes them. The fixture setup clears OTP cooldown only for the three reserved demo emails in this launcher's own database, so interactive requests can begin immediately. The reserved synthetic admin’s MFA attempt/counter fixture is also reset before browser listeners open, so seeding does not consume the first interactive authenticator code. Ordinary user OTP and MFA rules are unchanged.

## Reserved fixture profile names
The 26 December browser run found that the dashboard listed three different accounts but their Identity profiles were all called `Member`. Groups correctly returned those stored names, and its UI deliberately replaced that generic label with `Member (id prefix)`. This was fixture setup, not a failed Groups name lookup.

The launcher now initializes and updates only its three reserved synthetic profiles before creating their circle:

```ts
for (const account of accounts) {
  const member = await providers.nativeLogin(account.email, { displayName: account.name });
  // Reserved fixtures can already exist in the persistent local database.
  await member.profile(account.name);
  members.push(member);
}
```

`await` runs each operation in order: sign in, persist the display name through Identity's existing profile API, then retain the signed-in session for circle setup. The object passed to `nativeLogin` supplies the name for a new account; `member.profile(account.name)` also repairs an already seeded account. No cross-service SQL or real account is changed. The running environment was corrected through the existing Profile screen without restarting its runtime. The same names then appeared in Groups through its ordinary Identity lookup. Ten focused member-name regressions and the root TypeScript check passed. A future launcher startup exercises the updated seeding loop; that restart was deliberately not performed during this acceptance run.

## Important syntax and startup order

From [app.mts](../../scripts/local/app.mts):

```ts
const providers = await startLocalProviders({
  webOrigin: `http://localhost:${ports.member}`,
  adminWebOrigin: `http://localhost:${ports.admin}`,
});
```

The object supplies two exact browser origins. `await` ensures Identity, Groups, Location, Realtime and their private dependencies are initialized before Media is connected. `.mts` explicitly selects a TypeScript ES module, allowing top-level await without changing every package's module format.

Media and Notifications migrations run against their own local databases before their routes start. Each migration and its filename receipt commit together, so restart does not blindly replay an existing table definition. The checked-in migration files remain the source of schema changes.

```ts
const gateway = localGateway(urls, providers.tls, providers.clientTls, ports.gateway);
```

The shared gateway builder receives actual listener URLs and temporary TLS material. APISIX validates backend certificates and presents its authorized client certificate. The browser apps use relative /v1 requests; the Vite proxy forwards these through verified HTTPS rather than sending requests to mocks.

The worker loop serializes revocation publication/consumption, Media outbox dispatch and image processing. It retries dependency failures instead of acknowledging unfinished work. The existing Groups/Location producer and feed loop runs in the shared providers. The loopback dashboard reports the local worker status.

### Why each app has its own cache folder

Vite prepares libraries such as React once and keeps the result in a cache folder. The member app, the admin app and the browser tests used to share `node_modules/.vite/deps`. When one of them rebuilt it, the others asked for files that no longer existed. The browser got `504 (Outdated Optimize Dep)` and the page stayed blank.

[app.mts](../../scripts/local/app.mts) now gives each app its own folder:

```ts
cacheDir: resolve('node_modules/.vite/local-web')
```

`resolve` turns the short path into a full path, so it does not depend on the app folder. If a page is ever blank, open the browser console first. A 504 for a file in `.vite` means a stale cache; stop the app, delete that app's cache folder, and start again.

## Known limits

### Announcement acceptance limit found on 26 December
The local announcement consumer currently resolves recipients using a map of reserved demo sessions:

```ts
const session = rosterSessions.get(groupId)?.();
if (!session) throw Error('No local roster session');
```

`get(groupId)` looks up a function for that circle. `?.()` calls it only if it exists. The launcher currently registers only `CircleUp demo`, so a circle created later through the browser has no entry. The Events API still accepts its announcement and stores a real outbox record, but the local Notifications callback cannot resolve recipients. The failed item remains pending rather than sending to guessed users. A scheduled reminder for a new circle has the same limit.

The [browser acceptance record](../../docs%20v2/team-tasks/pavi-acceptance-2026-12-26.md) and [Niviya handoff](../../docs%20v2/team-tasks/pavi-notifications-handoff-2026-12-26.md) report this as a local runtime integration failure owned by Niviya's Notifications integration. It does not prove an Events persistence defect. Recipient membership must be established before inbox insertion; bypassing that check would be wrong. A future owner-approved update should use the established certificate-scoped Groups member-list interface for every eligible circle instead of a demo-session map. That replacement is proposed, not implemented here. Production Arrival Alerts delivery remains disabled, and this announcement limitation must not be confused with that separate hold.

### Other local limits

Identity-policy and aggregate-audit handlers are absent from the release snapshot. The local admin menu omits those unfinished pages rather than substituting mock results. The normal deployed/admin entry retains its existing menu. External email, deployed private storage/queue infrastructure and physical Android behavior remain separate acceptance work.

If a port is busy, use a different instance profile; never stop shared owners to free ports. The launcher checks all requested TCP ports and the LiveKit UDP port before provisioning, and never kills port owners or silently chooses another browser port. Inspect `.tmp/local-app.err.log` and `.tmp/local-app.out.log` when started by the assistant in the background. Start from the documented directory because source paths and runtime records are relative to it.

## Verification

Verified after startup: all six services returned HTTP 200 for health and readiness over mTLS. A real Chrome session passed admin email login, authenticator MFA and a Groups policy read. A separate member session passed login, opening the three-member circle, live realtime connection, viewing the processed sample image and loading the persisted welcome notification. The browser used ordinary HTTP localhost without a certificate-validation bypass. Focused TLS/session/browser tests passed 26 cases; the developer-dashboard boundary test also passed.

Exercise: request a demo code in the member app, retrieve it from the dashboard, open the demo circle, download its processed image and mark its welcome notification read. Then sign in to admin with the same demo email and the current dashboard authenticator code. Explain which steps use fixtures and which persist actual SQL changes.

The realtime transport requires an absolute API origin because it constructs a URL before requesting a ticket. The web host now falls back to `window.location.origin`, while ordinary relative API requests still pass through the Vite proxy. An empty string worked for ordinary fetch paths but failed this URL-construction step once a circle became active. The three-member seeded circle exercises that path.

## Draft PR verification

On the integration candidate including release Media expiry fix #33, local `pnpm check` passed lint, type checks, contracts, 289 tests (109 opt-in cases skipped) and both builds. `pnpm integration:verify` separately passed 11 actual-provider/gateway/browser/mobile-adapter cases, with one older standalone browser case skipped. Generated screenshots/reports were moved under ignored `.tmp/working-features-evidence` and are excluded from source control. Hosted GitHub Actions were intentionally skipped at Nandha’s request because available Actions time was exhausted. These are local author checks, not independent review or production acceptance.

## Separate acceptance instances (26 December 2026)

Before: fixed ports and a fixed Compose project conflicted with the existing environment.
After: [runtime-config.ts](../../scripts/local/runtime-config.ts) derives all ports from one validated offset; [app.mts](../../scripts/local/app.mts) passes them to services, browser origins, Redis, the dashboard, gateway and LiveKit webhook. The default project and port numbers stay unchanged when no overrides are supplied.

```powershell
$env:CIRCLEUP_LOCAL_PROJECT_NAME = 'circleup-pavi-acceptance-20261226'
$env:CIRCLEUP_LOCAL_PORT_OFFSET = '20000'
pnpm local:up
```

```ts
const ports = Object.fromEntries(
  Object.entries(defaultPorts).map(([name, port]) => [name, port + portOffset]),
) as LocalPorts;
```

`Object.entries` changes an object into name/value pairs. `map` transforms each pair: member port `5173` plus `20000` becomes `25173`. `Object.fromEntries` builds the object again. `as LocalPorts` tells TypeScript its expected shape; it does not validate values at runtime. The preceding checks reject invalid names, negative offsets and ports above `65535`. The mapped type `[K in keyof typeof defaultPorts]: number` means every existing port name must have a numeric value.

Compose prefixes its named PostgreSQL volume with the project name, so this profile uses `circleup-pavi-acceptance-20261226_local-postgres`. No external volume or fixed container name is used. The launcher refuses existing project containers owned by a different checkout before calling Compose up. The volume carries no label, because changing its settings would make Compose offer to recreate it and lose the data. Ownership is stored in the `circleup.local.directory` label. Only reserved `example.test` accounts, sample media and synthetic coordinates are seeded in the isolated databases. Arrival inbox delivery remains unconnected; Teacher Tracking is not enabled.

LiveKit's HTTP mapping uses the configured host port. Its RTC TCP/UDP ports are changed both in its generated configuration and Compose targets, so advertised media ports agree with published ports. The webhook uses the selected host relay port. The separately published combined browser run exercised Calls using fake media devices; physical-device behavior still requires separate acceptance.

The ignored `.tmp/local-app/runtime.json` stores the absolute checkout path, process ID, instance ID, project name and complete ports before provisioning. It adds the unique gateway name once created. A failed startup therefore leaves enough information for targeted cleanup. Keep one running launcher per checkout; use another worktree for another concurrent profile.

From [cleanup.mjs](../../scripts/local/cleanup.mjs):

```js
for (const container of targets) {
  if (container.Config.Labels?.['circleup.local.directory'] !== directory) {
    throw new Error('Runtime resource ownership mismatch; refusing cleanup');
  }
}
```

`?.` means read the property only if labels exist; missing labels produce `undefined`, which means the resource is older than the labels and is accepted. Validation completes for every selected resource before the stop command changes anything. Cleanup selects the recorded gateway name and Compose project, then stops exact inspected IDs. It does not remove containers, networks or volumes. Stale legacy records are deliberately rejected rather than guessing the default project. This is a local ownership safeguard, not protection against someone deliberately changing Docker labels or runtime files.

Run focused checks with `pnpm exec vitest run tests/local-runtime-config.test.ts tests/local-dashboard.test.ts tests/local-cleanup.test.ts`, then `pnpm typecheck`. Expected: configuration defaults/offset validation, dashboard links and access restrictions, and cleanup selection/rejection tests pass. The separately published acceptance evidence records browser results and remaining integration/device limits. Existing historical verification above applies to earlier work, not this new acceptance run.

Exercise: calculate the PostgreSQL port for offset `20000`, then explain why a project name alone cannot fix a host-port conflict. Change the offset in a disposable test and check that the dashboard links follow it without touching an existing runtime.

### Compatibility and restart boundary

Default project and port numbers are unchanged. Containers made before ownership labels existed are accepted, so an older local database keeps working. Another checkout's label is always refused. A runtime record without ports is rejected, so run the old `pnpm local:down` before updating. The preflight also requires infrastructure ports to be free: stopping only the foreground Node process can leave its database/LiveKit ports occupied. Use the recorded instance-specific `local:down` before a later restart of that owned instance. Do not stop an older shared environment to make default ports free; choose another isolated profile instead. One running instance per checkout is supported because the checkout has one runtime record. These constraints need review before treating this launcher as a general replacement for older shared setups.
