# Mobile shell and email login — MO-A01

Mohan owns this shell; Niviya reviews it. Work is isolated on
`feat/mo-a01-mobile-login`, integrated with release. It does not include the
independent Media PR changes. Read [the short study guide](STUDY.md) first for
the flow and changed-file map.

## What works

Requests now include `X-CircleUp-Client: mobile`, required by session-enabled
Identity. The prior Groups/Map development screen remains available with
`EXPO_PUBLIC_GROUPS_DEMO=1`; restart Expo after changing it. It uses synthetic
accounts and is not connected to the login controller. The normal login screen
retains its documented map slots. Real Groups/Maps acceptance remains pending.
See the [release integration lesson](../../learning/mobile/01-release-integration.md).

The member flow requests an email OTP, verifies a six-digit code and opens the
group list. Registration adds display name, birth date, region and explicit
consent/version. Identity decides age eligibility. The controller supports
resend cooldown, failed/expired code feedback, loading/empty/denied/offline
states, retry and cursor pagination. It clears local access immediately on
logout and ignores responses from requests that finish after logout.

Access and optional refresh tokens live only in controller memory. The UI state,
device files and logs do not contain them. Restarting the app requires sign-in.
Persistent sign-in with Keychain/Keystore is a later integration step; do not
substitute AsyncStorage. Expired tokens refresh once when possible, and a 401
after refresh returns to sign-in. A refresh response must rotate the token.
Returning from background refreshes the group snapshot. Server-side auth remains
authoritative; client validation does not grant group access.

The ordinary mobile flow sends `admin: false`. An MFA challenge is not treated
as a session and directs the user to admin sign-in. There is no mobile admin
privilege switch. Email/OTP, refresh and group payloads use the current OpenAPI
contract, and HTTP failures display fixed messages rather than server details.

## Run against the existing mock

Use Node 24 and pnpm 10.28.2. Install from the root lockfile and start the JSON
mock in one terminal, then Expo in another:

```sh
pnpm install --frozen-lockfile
pnpm mock
```

```sh
adb reverse tcp:17880 tcp:17880
pnpm mobile
```

Expo development defaults to `http://127.0.0.1:17880/v1`. Use an Android
development device/emulator with reverse forwarding; alternatively set
`EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:17880/v1` for the Android emulator.
An Expo development build compatible with this repository's SDK/native versions
is required. Do not assume an arbitrary Expo Go version is compatible.

The existing mock accepts any six-digit code and returns a sample session/group.
It sends no email, creates no account, persists no group changes and has no
refresh token in its sample response. The app shows **Demo API** when configured
for mock mode. Do not use the mock as real signup/session evidence.

## Connect real services

Set Expo public configuration before starting/building the client:

```text
EXPO_PUBLIC_API_MODE=gateway
EXPO_PUBLIC_API_BASE_URL=https://your-configured-host/v1
EXPO_PUBLIC_CONSENT_VERSION=v1
```

Replace the illustrative host and consent version with agreed deployment values.
All EXPO_PUBLIC settings are included in the bundle: never store secrets there.
Production requires an explicit HTTPS gateway and rejects mock mode, embedded
credentials, query tokens and invalid paths. HTTP is accepted only for local
development mocks. Do not disable certificate checks; device trust/environment
configuration belongs to the gateway handoff.

The base URL already includes `/v1`; API helpers append `/auth/...` or `/groups`.
Mobile uses bearer tokens and JSON refresh tokens, with browser cookies omitted.
Requests have a 10-second timeout. Backend OTP expiry, throttling, session
revocation and membership checks remain the server's responsibility.

## Navigation handoff

`features/shell/GroupScreen.tsx` exposes `overview`, `photos` and `location`
render slots. Pavi and the Media owner can supply feature screens using
`LoginShell`'s `slots` prop without replacing authentication. Defaults are empty
shell content, not implemented albums/maps. No fake create/invite/upload actions
are presented. Only a group returned by the authenticated list can be selected.

## Verification and common failures

```sh
pnpm check
pnpm --filter @circleup/mobile exec expo export --platform android --output-dir ../../.tmp/mobile-mo-a01-export
```

Tests cover contract-shaped requests, safe errors, transport timeout, production
configuration, signup/sign-in, OTP failures, refresh/rotation, pagination, offline
recovery and stale responses after logout. Device rendering, keyboard/autofill,
TalkBack, permission prompts and real Identity/Groups acceptance require Android
evidence. A bundle export alone is not a device pass.

On 19 December, `pnpm check` passed with 23 tests (17 mobile and six service
probe tests), contracts, backend/mobile types and web/admin builds. Android
Hermes export passed, and a real HTTP walkthrough against the existing local
mock passed OTP request → verify → group list → logout. The initial commands ran
on installed Node 22.24.0. Verification was then repeated successfully with a
checksum-verified portable **Node 24.24.0**: full `pnpm check`, Android Hermes
export and the local HTTP walkthrough all passed. The installed Node and system
PATH were not changed; the portable runtime stays in ignored `.tmp/node24`.

PR preparation also verified all six application Docker image builds and the
shared gateway transport (41 REST routes, upload bytes, header isolation, edge
TLS, backend mTLS rejection and WebSockets). All eight PR-format validator
self-tests passed, as did the prepared title/body. A test merge with the Media
branch is clean after moving this guide's project README link away from Media's
insertion point. These are local results; publication must trigger hosted CI.

**Mobile/device testing is Pending, deferred by Mohan on 19 December.** Emulator
setup was stopped before downloading tools/images or creating an AVD. Native UI,
keyboard/autofill, TalkBack and device lifecycle evidence are not claimed.
Identity and Groups in this checkout remain starter handlers; actual HTTPS
gateway/test-OTP access is needed for real-service acceptance. Hosted CI and peer
review also remain pending. No push or PR action is included in this work.

If the mock cannot be reached, check port 17880, reverse forwarding and the base
URL. If configuration is rejected, supply a valid `/v1` URL and restart Expo to
replace bundled settings. Expired OTPs need a fresh code. Server sign-out failure
still clears local tokens and reports that revocation was not confirmed.

MO-A06 adds the normal Map-slot sharing controls. See [the run guide](features/location/README.md) and [learning lesson](../../learning/mobile/02-android-location-sharing.md). Default-off real GPS, native/deployed acceptance pending.
