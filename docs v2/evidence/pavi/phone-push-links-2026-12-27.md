# feat(mobile): add Android inbox push and explicit invitation links

Recorded 2026-12-27T07:29:15.482080+00:00 on feature branch `feat/phone-push-and-links`.

Android inbox push and custom-scheme invitation handling are implemented locally. The existing Expo dependency/lock changes were resumed, not recreated.

Implemented: Firebase HTTP v1 sender with separate phone claim flag, generic payload, current preference/mute checks, stale-token removal, explicit native registration/removal, bounded pre-logout cleanup, cold/warm invitation parsing and authenticated preview before explicit response. HTTPS App Links await a trusted domain/signing association. iOS/APNs and closed-call full-screen ringtone are not implemented by this inbox-push increment.

Static checks: root TypeScript PASS, mobile TypeScript PASS, focused ESLint PASS, contracts PASS (123 paths/30 examples), diff whitespace PASS. Parser and generic-payload regression tests are added for mandatory CI; extra local tests, browser rehearsals and APK builds were deliberately not run. Full local pnpm check is not claimed.

Blocked: Firebase project/service-account configuration and approved native client configuration/app ID, later authorized native build and device acceptance. Worker remains disabled without PHONE_PUSH_ENABLED=1 and FIREBASE_SERVICE_ACCOUNT_FILE. No production sender, existing runtime, database migration or certificate was changed. Push transport is best effort and may retry generic notices; no exactly-once or physical-device acceptance is claimed.

Status: published in PR #146; existing code head `b7077bd` has successful hosted CI (run `52080441898`). Reviewer approval, Firebase configuration and later device acceptance remain separate gates.

## Configuration preparation inspection

Inspected the existing app and worker configuration without reading secrets or
creating credential files. Expo declares the local test package
`com.anonymous.circleup`; the inspected generated Gradle files use the same
namespace and application ID. The existing local APK was read-only inspected:
package `com.anonymous.circleup`, version 1.0.0, version code 1. Its debug
signer SHA-256 is
`FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C`
and SHA-1 is `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`.
This is an existing debug APK signer only, not a Play signing identity, and
does not prove the APK contains this PR or has FCM configured.

`apps/mobile/app.config.ts` maps `CIRCLEUP_FIREBASE_ANDROID_CONFIG` to
`android.googleServicesFile`. The Notifications sender uses service account
`project_id` to form its FCM HTTP v1 project endpoint, and worker creation
requires `PHONE_PUSH_ENABLED=1` plus `FIREBASE_SERVICE_ACCOUNT_FILE`. The
standalone worker command does not load env files. Ignore rules cover the
proposed local credential paths and Firebase JSON files. No credential files
were created or read.

The current Android parser accepts the custom `circleup://join#TOKEN` scheme.
There is no HTTPS intent filter in the Expo config. The HTTPS hostname, final
app ID and organization approval remain operator decisions. The existing
debug signer can support an approved test association only; it must not be
published as the production association. The assetlinks JSON and matching
exact-origin parser work are prerequisites for HTTPS App Links. Firebase
Hosting is not required to host that JSON.

Operator preparation only: select an existing approved Firebase project and
confirm the permanent app ID; request FCM HTTP v1 enablement and a dedicated
least-privilege service account, subject to the organization's JSON-key policy;
choose the HTTPS hostname and signing identity; then separately authorize a
native build and device acceptance. Keep the push worker disabled during this
preparation. These are inspection findings and requirements, not evidence of
Firebase authentication, FCM delivery, Android link verification or device
acceptance.

Mandatory first-CI findings: main/teen-parent checks rejected delayed local
logout, and account-deletion fixtures reused one Android token for two users.
Corrected by preserving immediate UI clearing, passing the departing credential
only to cleanup, scoping stored device IDs per account, and making deletion
fixtures use distinct synthetic tokens. Hosted CI verified these corrections on
`b7077bd`. This follow-up changes only the existing guide and evidence;
`git diff --check` PASS. No code tests were repeated locally.
