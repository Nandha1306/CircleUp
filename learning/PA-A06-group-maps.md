# PA-A06 · Geographic map increment and explicit demo

[Previous: Location policy](PA-A05-location-policy.md) · [Index](README.md) · [Next: Timing](PA-A07-timing.md)

## Current increment: CU-116 — web map implemented

This web increment adds a real geographic map and explicit foreground-sharing
controls to signed-in Groups. The two-browser acceptance test passed after
the merge with `release`; real device sensors and native maps are not tested.
Mobile remains on its demo map; unfinished native changes are outside this web
PR. Opening a map does not request device location. The legacy park below remains
a labelled demo.

| Before | Current local change |
| --- | --- |
| Every map used park percentages | Signed-in web maps use geographic degrees; mobile keeps the demo park |
| The shared map published selected demo places | Web sharing requires consent before a browser location watcher |
| Signed-in web Groups had no geographic viewer | A read-only web viewer renders authorized group locations |
| Mobile owned the consent controller | The same controller is shared; the old mobile import still works |

### Geographic coordinates and rendering

[geographic.ts](../packages/location-ui/geographic.ts) keeps positions in degrees,
the angular units used for latitude and longitude. Unlike the demo conversion,
it does not discard positions outside a small park. MapLibre/GeoJSON use
longitude (east/west) before latitude (north/south):

```ts
geometry: { type: 'Point' as const, coordinates: [marker.longitude, marker.latitude] },
```

`as const` tells TypeScript that `type` is exactly `'Point'`, not arbitrary text.
Invalid positions and points without a verifiable future expiry are hidden.
Point expiry, share expiry and pin expiry are separate checks. Stopping a share
removes its point; an independent pin retains its own lifetime.

The [web renderer](../apps/web/GeographicMap.tsx) uses OpenFreeMap's Liberty
style and keeps OpenFreeMap, OpenMapTiles and OpenStreetMap attribution visible,
including after tile errors. It never enables map-provider location tracking.
Markers stay in the app; tile requests receive no group credentials or IDs.
The tile provider can see the viewer's IP address and requested geographic area.
MapLibre GL JS 6.23.1 requires WebGL2. Public tiles need internet access; no
offline downloader is implemented. Read the
[provider quick start](https://openfreemap.org/quick_start/).

### Consent and request order

[LiveLocation](../packages/location-ui/LiveLocation.tsx) owns the signed-in web UI
(mobile does not use it; see [which app gets which map](#which-app-gets-which-map)).
Opening it reads an authorized snapshot only. The user must press Share my real
location and confirm the group, two-minute sharing duration and stop behavior before:

```ts
await runtime.controller.start(id, 120, false, true);
```

The arguments mean this group ID, 120 seconds, no background collection, and
explicit consent. `await` waits for the controller operation to finish. The
[shared controller](../packages/location-ui/sharing.ts) is extracted from the
existing mobile controller; that old file re-exports it to preserve callers.

The order is consent, availability/permission, server admission, then the device
watcher. The browser permission request obtains a real fix before server admission,
so denial produces a clear message and creates no share. Browser collection then
starts a movement watch and requests a fresh fix every 30 seconds; stationary fixes
remain fresh instead of relying on a stale point. Server point records still expire
after 60 seconds. The 120-second share duration keeps an active consented session
long enough for a 90-second stationary acceptance check.
Each
point is checked for permission, timestamp, expiry and the consent generation.
A generation is a counter for one consent: Stop changes it, making callbacks
from an old share harmless. Both new adapters cap first-fix waits at ten seconds.

[LocationClient](../packages/location-ui/client.ts) uses the current login token
and rejects local-demo tokens or an account change during token acquisition.
It reuses the admission idempotency key after an uncertain network result; this
key lets the server recognize a retry instead of creating a second share.
Stop cancels pending point writes before deleting the share. Screen cleanup
cancels other requests while still allowing server cancellation to finish.
No coordinate or credential is logged or placed in a URL by this code.

Groups' existing authenticated realtime feed supplies invalidations and fresh
snapshots. The viewer also rechecks snapshots every two seconds. Denied/failed
reads clear positions and stop collection. Hiding the screen, leaving the group,
logout, expiry and Stop invalidate collection. Cancellation failure remains
stop-pending; it does not restart GPS. Pin creation is a separate explicit action.

This web PR does not change the mobile Map slot: mobile remains on its existing
demo park. The native map experiment is excluded from this PR, and no Android
APK or device acceptance is claimed. The existing background-sharing runtime
and its verified-integration gate remain unchanged.

### Correction: preserve browser fetch behavior

The first guest-readiness failure was a JavaScript receiver issue, not a denied
membership. `LocationClient` stored browser `fetch` as a property and called it
as `this.fetcher(...)`. Calling a function as an object method supplies that
object as `this`. Chrome rejects the client object as the receiver of its native
Window function, so the request failed before reaching the network.

The client now calls a local function value after the same token and cancellation
checks:

```ts
const fetcher = this.fetcher;
const response = await fetcher(this.base + path, {
```

No authentication, membership or consent check is skipped. A regression transport
that enforces the browser receiver rule failed before this change and passed
afterward; a separate Chrome probe reproduced `Illegal invocation` directly.

The Metro resolver experiment for mobile is not part of this PR. The mobile app
keeps its existing [metro.config.cjs](../apps/mobile/metro.config.cjs).

### Executed verification and remaining blockers — 24 December 2026

- Before the two-stage readiness correction, `pnpm check` cycle 4 passed lint,
  TypeScript checks, contract validation,
  **356 tests**, **113 optional skips**, and server/web/admin builds.
- The single-assignment `controller` in the bridge test is now `const`. Its
  failure callback closes over that variable but runs later, after the controller
  is initialized, so the binding does not need reassignment. The
  browser event assertion uses `snapshot.changed`, the public event emitted by
  `packages/events/group.ts`; it matches the validator in
  `packages/realtime-client/protocol.ts` and the OpenAPI event frame. The contract
  did not change.
- Browser round 1 rendered two member markers and fitted both maps, then failed
  the strict owner tile-ready wait at 45 seconds. The captured final diagnostic
  showed owner `load` and `idle` with all resources settled, but that happened
  after the wait had timed out. Guest still had one sprite request in flight and
  had not fired `load`. WebGL2 was healthy on both pages, and no context loss
  occurred. An earlier diagnostic recorded owner viewport tiles and glyphs
  pending, while the guest map was below the viewport. There were no HTTP
  errors or MapLibre error events. Nineteen tile requests ended as `ERR_ABORTED`
  after Fit changed the viewport; those cancellations were expected.
- Direct resource probes recorded in `.tmp/map-resource-probes.json` returned
  style 200 in 10.2 seconds and planet metadata 200 in 1.8 seconds. The font
  request returned 200 but its body did not finish within 15 seconds; 66,756
  bytes had arrived. A separate Node connection attempt timed out after 10
  seconds. This confirms slow or stalled transport during the probes, but does
  not establish the underlying cause.
- MapLibre has two different notions of readiness. `style.load` means the style
  document has been installed. The first later `render` means the map renderer
  can draw the style and local member markers. Full map `load` waits until the
  style and its source/tile managers report complete. The implementation keeps
  these states separate:

  ```ts
  interface MapLoadState {
    loaded(): boolean;
    areTilesLoaded(): boolean;
    isMoving(): boolean;
  }

  styleLoad() {
    this.styleInstalled = true;
  }

  render(map: MapLoadState): GeographicReadiness {
    if (this.styleInstalled) this.renderedAfterStyle = true;
    this.tilesComplete = this.renderedAfterStyle && !this.resourceFailed &&
      !map.isMoving() && map.loaded() && map.areTilesLoaded();
    return this.current();
  }
  ```

  `MapLoadState` is a TypeScript interface: it lists the three methods the
  readiness helper reads from the current MapLibre map. `&&` means every
  condition on the right must be true before `tilesComplete` becomes true.
  The helper lives in [map-readiness.ts](../apps/web/map-readiness.ts).
  The first render after style installation makes the section `aria-busy="false"`, so users can see
  locally rendered markers while basemap resources continue loading. The
  separate `data-map-tiles-ready` attribute remains false until the map is not
  moving and MapLibre reports both loaded style and loaded viewport tiles. A
  movement or resource error resets this strict state. The browser acceptance
  test clicks Fit on both maps and requires both tile-ready attributes within
  45 seconds; it does not treat `style.load` as proof that real tiles finished.
  The existing 15-second partial-loading warning remains in place.
- Browser round 2 reran the same two-stage readiness code; it added no further
  implementation change. Both renderers became
  ready, two markers appeared, Fit ran for both maps, and consent plus the
  denied-permission check ran. The strict owner tile-ready wait still timed out
  at 45 seconds (browser test line 231). Final diagnostics showed four owner
  tiles pending and none complete; the guest had two tiles, two glyphs and two
  sprites pending. Both WebGL2 contexts were healthy with error code zero and no
  context loss. Both maps emitted `style.load` and `render`, but neither emitted
  `load` or `idle`. The detailed artifact is `.tmp/map-loading-diagnostic.json`;
  round-one and baseline artifacts are `.tmp/map-loading-round1.json` and
  `.tmp/map-loading-baseline.json`. The resource probes are in
  `.tmp/map-resource-probes.json`. This confirms unresolved map resources during
  both attempts, not the transport cause.
- Two browser correction rounds in the previous cycle failed the strict tile
  gate. Pavi authorized a new bounded cycle on 24 December, with a maximum of
  two unsuccessful correction rounds. Historical `pnpm check` cycle 5 passed lint, types, contracts, **358 tests**
  and builds; **113 optional tests were skipped** (53 test files passed and 16
  skipped). This green check does not complete two-member browser acceptance.
- A historical Android JavaScript/Hermes export passed with 744 modules and an
  approximately 2 MB bundle. It does not compile native MapLibre libraries.
  Android compilation is now investigated independently of browser acceptance,
  as requested by Pavi. Compilation, installation and physical-device location
  behavior must each be reported separately; an export proves none of them.

### Recovery correction: diagnostics during map removal

The saved network browser run reached its final JavaScript-error assertion. A
fresh reproduction captured the complete stack in `.tmp/cu116-stack-trace.log`:
`Object.values` → MapLibre `areTilesLoaded` → injected diagnostic `report` →
the canvas context-loss listener. This is a test observer defect, not an
application location failure. Access revocation unmounts the map; MapLibre's
`remove()` clears its style before releasing WebGL. The observer then tried to
read `style.tileManagers`, which no longer existed.

The actual observer code in [map-diagnostics.ts](../tests/helpers/map-diagnostics.ts)
now checks whether the map still has a style before querying source readiness:

```ts
const hasStyle = Boolean(mapInstance.getStyle());
// Inside the diagnostic value object:
styleLoaded: hasStyle ? mapInstance.isStyleLoaded() : false,
tilesLoaded: hasStyle ? mapInstance.areTilesLoaded() : false,
```

`Boolean(value)` converts a present style object to `true` and a missing value
to `false`. The conditional expression `condition ? a : b` evaluates only the
chosen side. After removal, these diagnostics therefore report `false` without
calling the unsafe source query. They still query real readiness on a live map.
No application exception is suppressed and the final empty-error assertion stays.

Teardown was a separate failure: the cleanup log stopped at the diagnostic
snapshot. A locator waits for a missing map to reappear; both pages can have lost
their map after revocation. Snapshot inspection now uses an immediate DOM read:

```ts
const section = document.querySelector('section[aria-label="Group geographic map"]');
if (!section) return { mapSectionPresent: false };
```

`querySelector` returns `null` when the section is absent. The early `return`
records that fact rather than waiting for UI that should stay removed. Other
viewers are still inspected. Round one then showed that finishing the snapshot
alone did not finish teardown: Chrome was closed while the owned proxy/WebSocket
connections remained open. Cleanup now follows the existing
`release-member-integration.test.ts` order: gateway, proxy sockets, browser, Vite,
then providers and fixture databases. Named cleanup stages retain evidence of
where a future failure occurs. The cleanup hook remains 30 seconds, and the strict
tile gate remains 45 seconds. Authentication, consent, stop, expiry and revocation
assertions are unchanged.

[map-diagnostics.test.ts](../tests/map-diagnostics.test.ts) executes the injected
observer with a live style, a removed style and a restored style. The missing-style
fixture deliberately throws if tile readiness is queried. A second regression
executes snapshot inspection with absent map sections and verifies neither viewer
uses a waiting locator. Both regressions and the existing readiness/geographic/
browser-location regressions passed: **14 tests**. Full check and browser-round
results for this bounded cycle:

- Diagnosis-only reproduction: `.tmp/cu116-stack-trace.log` captured the full
  missing-style stack and the separate 30-second snapshot/teardown failure.
- Correction round one: `.tmp/cu116-correction-round1.log` passed renderer and
  tile gates but failed the unchanged stop-sharing marker assertion (three
  markers instead of two after server cancellation). The diagnostic snapshot
  completed, but teardown still timed out. This does not establish whether the
  marker delay is a delivery latency issue or another application defect.
- Correction round two: `.tmp/cu116-correction-round2.log` failed the unchanged
  owner renderer-ready wait at 45 seconds. The public style request failed with
  `net::ERR_TIMED_OUT`; other public tile responses remained unfinished.
  Teardown completed through all providers and fixture databases, without a hook
  timeout. No third browser correction is allowed in this cycle.
- The first full `pnpm check` passed lint, server/mobile types, contracts, tests
  and builds: **357 passed, 116 skipped**. These skips include optional database
  suites not enabled by that invocation, so the count differs from the historical
  358/113 result. Final `pnpm check` after the cleanup-order change also passed
  all stages with **357 passed, 116 skipped**, in
  `.tmp/cu116-correction-final-check.log`. `git diff --check` passed.

Android compilation was attempted independently in a fresh ASCII-path temporary
project (`cu116-native-attempt-20261224-c` under the Windows temporary directory).
Expo prebuild generated native Android files and the Gradle wrapper there,
without replacing the saved mobile project. `assembleDebug` needed the wrapper's
declared Gradle **9.4.1** distribution; the download stayed at a zero-byte partial
file, including an escalated retry. The bounded attempt was stopped without an
APK. This is a toolchain-download blocker, not evidence that native code compiles.
See `.tmp/cu116-android-compilation.txt` for the attempt summary. Physical-phone
installation, GPS, permissions and lifecycle testing were not performed.

### Recovered browser evidence — earlier runs

This section records runs from before the merge. The passing run is described in
[Merge with release](#merge-with-release-names-and-fewer-redraws).

The saved browser records are inconsistent. `.tmp/cu116-cycle2-round1.log`
contains a passing test result, while `.tmp/map-network-browser-round1.log`,
`.tmp/map-cycle3-browser.log` and `.tmp/map-cycle4-browser.log` record failures;
the aggregate `.tmp/cu116-cycle2-check.log` skips the opt-in browser test. The
recovered evidence therefore does not establish a repeatable current acceptance
result. Keep the existing assertions and timeouts, rerun the acceptance test,
and report its result separately from real-device location verification. The
browser test uses simulated GPS; its service, APISIX, membership RPC, transactional
events, WSS and public map tile dependencies are real.

Before: the failing run only established a stopped database point with three
rendered markers. After: [map-stop-trace.ts](../tests/helpers/map-stop-trace.ts)
connects four observations without adding waits between cancellation and the
existing marker assertion. The trace in `.tmp/cu116-stop-trace.json` showed:

| Time after trace start | Observation |
|---|---|
| 143 ms | Owner DELETE response: 204 |
| 239 ms | A second owner DELETE response: 204 |
| 425 ms | Guest WSS `snapshot.changed` frame |
| 475 ms | Guest snapshot HTTP response: 200 |
| 477 ms | Guest DOM: two markers, including the independent pin |
| 491 ms | Diagnostic body reader completed: one share, one pin, owner absent |

A WSS **invalidation** tells the client to fetch fresh authorized data; it does
not itself remove a marker. The snapshot body supplies that data, then React
updates the view. The diagnostic body reader runs independently of the
application reader, so its completion can be recorded after the DOM update.
The existing controller stop plus the view's server-share cleanup explain the
two DELETE responses. This trace does not prove those repeated requests caused
the previous slow run. The earlier delay did not reproduce; its root cause
remains unconfirmed. Do not describe it as an application defect that was fixed.

The trace records counts rather than protected data. For example, the actual
snapshot observer converts the private response into this summary:

```ts
record(viewer, 'snapshot-body', {
  shares: shares.length,
  pins: Array.isArray(body.pins) ? body.pins.length : 0,
  ownerPresent: shares.some((share: { userId: string }) => share.userId === ownerId),
  points: shares.filter((share: { latestPoint?: unknown }) => !!share.latestPoint).length,
});
```

`some` returns `true` if any share belongs to the owner. The comparison uses the
ID only in memory; the saved trace contains the resulting boolean. `filter`
keeps shares with a point, and `.length` counts them. Neither points nor IDs are
written. Response-body inspection happens after the response event and never
supplies application state. A `MutationObserver` watches DOM changes to report
the actual marker count. The two regressions in
[map-stop-trace.test.ts](../tests/map-stop-trace.test.ts) verify correlation,
exclusion of IDs/tokens/coordinates, and handling a 304 response without parsing
its absent body. Together with existing location/readiness tests, **22 focused
tests passed**. Final `pnpm check` passed lint, server/mobile types, contracts,
tests and server/web/admin builds: **359 passed, 116 optional tests skipped**
(52 test files passed, 19 skipped). Evidence: `.tmp/cu116-cycle2-check.log`,
24 December 2026, base commit `826c12c` with uncommitted CU-116 work.
`git diff --check` also passed. No assertions or timeouts changed, and no code
was committed, pushed or published.

**Public-style download:** the exact failed URL was
`https://tiles.openfreemap.org/styles/liberty`. A fresh direct 15-second curl
probe downloaded 43,311 bytes with HTTP 200 in 2.76 seconds. Two isolated Chrome
fetches downloaded the same size in 538/274 ms over HTTP/3. Chrome reported
`Cache-Control: max-age=86400, public`; neither response was from its disk cache
or a service worker. Evidence: `.tmp/cu116-style-probe.json`. No provider,
browser proxy, cache behavior or timeout was changed. These successful probes
do not establish the transport cause of the historical timeout.

**Proxy distinction:** sandbox command variables point at unavailable
`127.0.0.1:9`. Escalated commands have no HTTP(S)/ALL proxy variables; Windows
WinHTTP and user proxy settings indicate direct access. Browser acceptance
uses a fresh Chrome context without an explicit Playwright proxy. Therefore
the sandbox proxy failure and the historical browser timeout are separate
observations, not proof of one shared cause.

**Android:** the distribution URL is
`https://services.gradle.org/distributions/gradle-9.4.1-bin.zip`, redirecting to
`https://github.com/gradle/gradle-distributions/releases/download/v9.4.1/gradle-9.4.1-bin.zip`.
The redirected probe timed out. A default wrapper cache contains extracted
Gradle 9.4.1 and `.zip.ok`, but no original archive or checksum metadata.
`validateDistributionUrl=true` validates the URL; it is not a checksum check.
The generated wrapper has no `distributionSha256Sum`. No verification setting
was disabled and no timeout was extended, but independent archive integrity
has not been established, so do not call this a checksum-verified distribution.

Two offline attempts with the cached extraction failed: first native-library
initialization, then an incorrectly configured `GRADLE_RO_DEP_CACHE` path plus
unavailable `org.gradle.toolchains.foojay-resolver-convention:1.0.0`. The latter
is partly a local tooling error, not solely a download outage. No artifact URL
was attempted by the offline plugin resolution. Evidence and cache paths are
in `.tmp/cu116-cycle2-android.txt`. That cycle ended without an APK.

The subsequent Android-tooling cycle added the official distribution checksum
to the isolated scratch wrapper while preserving its URL, URL validation and
10,000 ms network timeout. The official Foojay 1.0.0 marker returned HTTP 200
online, so a plugin upgrade is not justified. However, neither bounded archive
acquisition attempt completed: resumed and parallel-range downloads ended with
curl error 28 after ten seconds without progress. The archive remains partial;
no checksum-verified distribution was available and **zero build rounds ran**.
No unverified cache was executed in this cycle. This is a download prerequisite
failure, not a new native compilation failure. The earlier native-library root
cause remains unconfirmed because its lower-level stack was not saved.
Evidence: `.tmp/cu116-android-cycle3-result.json` and
`.tmp/cu116-android-cycle3-diagnostics.txt`. See the
[Android integrity and device steps](mobile/02-android-location-sharing.md#android-tooling-integrity-gate-cu-116)
for the exact digest, cache correction and unperformed build/device commands.
ADB listed no connected devices. Phone installation, permissions, real GPS and
lifecycle testing remain unperformed, independently of browser acceptance.

On 24 December, the lead reprioritized web acceptance. The Gradle 9.4.1 archive
was later independently verified against its expected SHA-256, but no Android
build was run after that verification. Mobile stays on its demo map in this web
increment; the unfinished native implementation is not part of this PR. No APK
or physical-device result is available.

The browser diagnostic helper is test-only. It records MapLibre load/style/source
events, per-class request counts and final map/WebGL state for each viewer, then
writes `.tmp/map-loading-diagnostic.json` before closing the browser. It stores
resource classes and statuses, plus allowlisted public OpenFreeMap resource URLs,
selected CORS headers and TLS/timing details. It excludes application URLs, request
bodies, member coordinates, group IDs and credentials. Console and provider error messages are sanitized and
capped. The readiness correction passed focused lint and 12 tests in
`map-readiness.test.ts`, `geographic-map.test.ts` and
`browser-location-bridge.test.ts`. The opt-in browser rerun is separate:

```text
pnpm exec vitest run tests/map-readiness.test.ts tests/geographic-map.test.ts tests/browser-location-bridge.test.ts
pnpm exec vitest run tests/real-map-browser.test.ts
```

The browser test's movement source is explicitly a fixture. A standalone Chrome
probe showed that Playwright's `setGeolocation` emits a code-2
`POSITION_UNAVAILABLE` error between fixes. The production adapter correctly
stops sharing on that error, so the test now uses
`tests/helpers/map-geolocation.ts` for continuous simulated movement. It retains
actual browser permission and initial-position checks, then emits fresh fixture
positions only to registered watches. Production code does not import this helper.
A new adapter/controller regression verifies that a real provider error after
the first fix still clears the watch, cancels the share and rejects late fixes.
This fixture does not certify physical sensor behavior or operating-system
permission recovery.

Map labels and member actions now use display names instead of raw user IDs; see
[Merge with release](#merge-with-release-names-and-fewer-redraws). Invitation
delivery remains manual.

Rebuilt native apps still need compilation and device validation. Never bypass
consent or access checks to make acceptance pass. Run the opt-in test only against
a fresh dedicated PostgreSQL container with bootstrap database `map_bootstrap`:

```text
pnpm exec vitest run tests/location-client.test.ts tests/browser-location-bridge.test.ts tests/geographic-map.test.ts tests/mobile-location.test.ts
pnpm check
```

For browser acceptance set `REAL_MAP_BROWSER_TEST=1`, `REAL_MAP_TEST_URL` to that
local bootstrap database and `REAL_MAP_VALKEY_URL` to a dedicated empty local
Valkey instance, then run `pnpm exec vitest run tests/real-map-browser.test.ts`.
The test creates the service databases required by migration guards and drops
only databases it created. Do not point it at an existing application stack.

Exercise: explain why a map viewer must not start a position watcher, and why
stopping collection locally must happen before waiting for network cancellation.

## Merge with release: names and fewer redraws

Merging the real web map with `release` changed two things: where marker names come
from, and when the map redraws its markers.

### Which app gets which map

[Location.tsx](../packages/location-ui/Location.tsx) chooses:

```tsx
export function Location(props: Props) {
  if (props.session && props.locationBridge) {
    return <LiveLocation {...props} session={props.session} />;
  }

  return <DemoLocation {...props} />;
}
```

A **prop** is a value a parent component hands to a child. `&&` here requires both a
signed-in `session` and a `locationBridge` (the code that reads the device's
location). `{...props}` passes all the props on.

| App | Has session | Passes `locationBridge` | Map |
| --- | --- | --- | --- |
| Signed-in web | Yes | Yes | Real street map |
| Signed-in mobile | Yes | No | Simulated park |
| Local demo | No | No | Simulated park |

**Mobile does not currently use the real map.**

### Names instead of user IDs

[Groups.tsx](../packages/groups-ui/Groups.tsx) now hands the member list to the map:

```tsx
{...{ id, account, members, MapView, Line, Button, session, locationOrigin, locationBridge }}
```

`{ id, account }` is shorthand for `{ id: id, account: account }`.
[LiveLocation.tsx](../packages/location-ui/LiveLocation.tsx) turns the list into a
lookup from user ID to name:

```ts
const identity = session.identity?.userId;
const labels = Object.fromEntries(members.map(member => [
  member.userId,
  memberName(members, member.userId),
]));

// The member list can still be loading, so the reader's own marker is named separately.
if (identity) labels[identity] = 'You';
const markers = visible ? geographicMarkersFor(data, clock, labels) : [];
```

`map` makes one `[id, name]` pair per member, and `Object.fromEntries` turns the
pairs into an object such as `{ u1: 'Asha', u2: 'Ben' }`. `?.` gives `undefined`
instead of an error when `identity` is missing.
[memberName](../packages/member-ui/names.ts) never returns a raw user ID:

```ts
if (!member) return 'Member';

// Groups repeats the id as the name when Identity could not be asked.
const name = member.displayName;
if (!name || name === userId) return member.role === 'owner' ? 'Circle owner' : `Member ${index + 1}`;
```

If two members share a name, or someone is literally named "You", the next lines of
the function add the first four ID characters to keep them apart. A sharer missing
from the list is labelled `'Member'` by
[geographic.ts](../packages/location-ui/geographic.ts).

### Redraw only when a marker changed

`LiveLocation` updates a clock every 500 ms so that expired points disappear. Each
update **renders** (runs the component again) and builds a new `markers` array.
[GeographicMap.tsx](../apps/web/GeographicMap.tsx) avoids redrawing for that alone:

```ts
// The parent rebuilds this list twice a second; redraw only when a shown marker really changed.
const drawn = JSON.stringify(markers.filter(isGeographicMarker));
```

A React **effect** (`useEffect`) is code that runs after a render. The list after it,
`[drawn, ready, attempt]`, is its **dependencies**: React reruns the effect only
when one of them differs from last time. Two arrays with the same contents are still
different objects, but two strings with the same characters are equal.

Example: Asha is reading the map and Ben is also sharing.

| Moment | Marker labels | `markers` array | `drawn` string | Marker effect |
| --- | --- | --- | --- | --- |
| Start, map ready | You, Ben | first array | text A | Draws two markers |
| 500 ms tick, same data | You, Ben | new array | text A again | Skipped |
| Ben's position changes | You, Ben | new array | text B | Removes and redraws both |
| Ben's point expires | You | new array | text C | Removes both, draws one |

The effect reads the list through `current.current`. `useRef` creates a box that
survives renders, and `current.current = markers` puts the newest list in it.
`ready` and `attempt` cover a map that has just become ready or is being retried.

### Browser evidence after the merge

The opt-in browser test passed its complete sequence on 24 December 2026, after the
merge with `release` (1 test, about 2 minutes, Windows Chrome). It covered refused
permission creating no share, both names on both maps, 90 seconds of standing still,
movement, a pin, stop sharing, an expired point and a removed member. Services and map
tiles were real; users, code delivery and positions after the first fix were fixtures.
A real device's location sensor has not been tested.

## Legacy demo exercise — synthetic positions only

This local exercise uses an imaginary park and three synthetic locations. It never
requests GPS permission or contacts a tile provider. Use only the local accounts.
A point belongs to a timed share. A pin has its own lifetime, so stopping a share
leaves the pin visible to authorized members.

## Start the demo

Follow the [Location setup](../services/location/README.md) first, including migration 002.
Run pnpm dev groups and pnpm dev location in separate PowerShell windows with their
database settings. Check /readyz on ports 8102 and 8105. From the root run pnpm web
and open http://localhost:5173 in two windows. Select an active test group with
at least three members. In the second window switch to User 2 and select the same group.

For Android, connect an authorized development phone, run the following in PowerShell
and open an installed development build. Mobile shows the simulated park; it does
not use MapLibre or the real map.

```powershell
$env:Path += ";$env:LOCALAPPDATA\Android\Sdk\platform-tools"
adb devices
adb reverse tcp:8102 tcp:8102
adb reverse tcp:8105 tcp:8105
adb reverse tcp:8081 tcp:8081
pnpm mobile
```

## Verify with two members

Browser MapLibre acceptance uses a two-member simulated-GPS fixture, real local
services, APISIX/RPC/WSS and public OpenFreeMap tiles. It verifies permission
denial, reciprocal displayed names, fresh updates through 90 stationary seconds,
the 120-second sharing session, stop removal and revocation. Server point expiry
remains 60 seconds. Use this status only after a fresh run; earlier logs are not
a substitute.

1. As User 1 choose Garden, press Share demo point and cancel. No new share should appear.
2. Confirm a share. User 2 should see a blue 1 at Garden. Send a new point at East bridge.
3. Post a pin at West gate. Stop sharing. The blue marker disappears and the orange P remains.
4. Start another share and allow 60 seconds for expiry. Check both clients again.
5. In a disposable group, remove the viewing member. Their map should clear, including pins.
   A 403 means membership, minimum group size or sharing policy denied access.
6. Background the app and reopen it. Old markers must stay hidden until a fresh snapshot succeeds.

## How the code works

Groups mounts Location for the selected active group. Switching accounts or groups
creates a new component. In this demo, `DemoLocation` inside
packages/location-ui/Location.tsx handles consent, posts
one simulated point at a time, and reads a fresh snapshot two seconds after the
previous response. A request counter discards stale responses. Hidden screens and
failed reads clear their data. Stop calls DELETE. Closing the app does not cancel
the server session, which expires after 60 seconds.

model.ts converts coordinates into percentages inside the park. The mobile park and
the web demo park use the same marker logic; web `Park.tsx` switches to
`GeographicMap` when `mode` is `'real'`. Points outside the park appear in the list.
Run pnpm check with GROUPS_TEST_URL set to include the database tests.

## Legacy demo boundary

These controls retain synthetic local accounts and fixed places. They never
request device location. The signed-in increment and its acceptance gaps are
described above; passing this demo does not complete CU-116.

## When a share stops, and when it only waits

A weak signal or a dropped connection is not a reason to stop sharing.

| What happened | Result |
| --- | --- |
| Sending a point fails with 401, 403, 404, 409 or 410 (the server refuses) | Share stops |
| Sending a point fails any other way (offline, 503) | That point is lost, sharing continues |
| Browser reports "position unavailable" or "timeout" after the first fix | Sharing continues |
| Permission withdrawn (error code 1) | Share stops |
| Reading the map fails with 401, 403 or 404 | Map cleared, share stops |
| Reading the map fails any other way | Last positions stay, with "Reconnecting" |

The check in [sharing.ts](../packages/location-ui/sharing.ts):

```ts
const status = (error as { status?: number }).status ?? 0;
if ([401, 403, 404, 409, 410].includes(status)) await this.stop();
```

The phone's transport attaches the same `status` to its errors with `Object.assign`,
which copies extra properties onto the error object. Without it a refusal would look
like a lost connection and the phone would keep collecting.

`as { status?: number }` tells TypeScript the error may carry a number; `?? 0` uses 0
when there is none, as with a network failure. The server still expires each position
and each share by its own clock, so keeping the old map cannot show a stale position
as live for long.
