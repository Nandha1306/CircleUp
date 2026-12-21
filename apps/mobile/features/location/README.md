# MO-A06 Android sharing - work in progress

Branch feat/mo-a06-background-location starts at release 223247a. Release is
Mohan's integration base from now on; implement on feature branches and keep
push/PR actions permission-gated. Existing dependency edits were preserved in
stash `preserve existing A06 dependency setup before release-based branch` and
restored as the three A06 Expo dependencies on this release-based branch.

controller.ts implements a platform-independent consent/permission/stop boundary:
server admission before collection, permission checks before every point, expiry,
foreground/background distinction, late-response protection and offline stop
retry. Tests use synthetic points only. No real device location was collected.

Native Expo Location/TaskManager/SecureStore dependencies are installed, but
native adapters, background task registration, short-lived credential handling,
notification/permission configuration and the normal login-shell Map slot still
need implementation. This increment is not a completed A06 feature.

Pavi's current release Location backend explicitly supports synthetic local
identities only and says never to send device GPS to its demo. Keep real
collection disabled until verified HTTPS/session/member integration exists.
Do not bypass this with a local identity token or by enabling a public flag.
No on-device testing is authorized now; it remains deferred.

Study flow: start checks explicit consent and gateway trust, requests permission,
asks the service to admit a share, then starts collection. Every callback checks
current permission and expiry. stop invalidates callbacks and stops native
collection before asking the service to cancel. Offline cancellation keeps a
share reference for retry and never restarts collection.

Run pnpm check for release-wide validation and the location controller tests.
Native/device and deployed acceptance remain pending.

Local verification: pnpm check passed on release with 217 automated tests,
including six A06 safety tests, lint, backend/mobile types, contracts and
web/admin builds. These are synthetic/controller tests, not native acceptance.
