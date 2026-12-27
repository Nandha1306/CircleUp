# feat(mobile): add Android inbox push and explicit invitation links

Recorded 2026-12-27T07:29:15.482080+00:00 on feature branch `feat/phone-push-and-links`.

Android inbox push and custom-scheme invitation handling are implemented locally. The existing Expo dependency/lock changes were resumed, not recreated.

Implemented: Firebase HTTP v1 sender with separate phone claim flag, generic payload, current preference/mute checks, stale-token removal, explicit native registration/removal, bounded pre-logout cleanup, cold/warm invitation parsing and authenticated preview before explicit response. HTTPS App Links await a trusted domain/signing association. iOS/APNs and closed-call full-screen ringtone are not implemented by this inbox-push increment.

Static checks: root TypeScript PASS, mobile TypeScript PASS, focused ESLint PASS, contracts PASS (123 paths/30 examples), diff whitespace PASS. Parser and generic-payload regression tests are added for mandatory CI; extra local tests, browser rehearsals and APK builds were deliberately not run. Full local pnpm check is not claimed.

Blocked: Firebase project/service-account configuration and approved native client configuration/app ID, later authorized native build and device acceptance. Worker remains disabled without PHONE_PUSH_ENABLED=1 and FIREBASE_SERVICE_ACCOUNT_FILE. No production sender, existing runtime, database migration or certificate was changed. Push transport is best effort and may retry generic notices; no exactly-once or physical-device acceptance is claimed.

Status: implemented locally, static checks verified; draft publication/review and mandatory CI are separate gates.

Mandatory first-CI findings: main/teen-parent checks rejected delayed local
logout, and account-deletion fixtures reused one Android token for two users.
Corrected by preserving immediate UI clearing, passing the departing credential
only to cleanup, scoping stored device IDs per account, and making deletion
fixtures use distinct synthetic tokens. Follow-up mandatory CI remains required.
