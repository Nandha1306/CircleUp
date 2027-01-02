# P3 HTTPS invitations - 29 December 2026

Branch/worktree: `feat/pavi-https-invites`, `.worktrees/pavi-https-invites`.
Base `fac302861ccd4a8ac95c1b8730c7ba7722faa0bc`; release publication waits for N1.

Implemented one public `EXPO_PUBLIC_CIRCLEUP_INVITE_HOST` setting, shared host
validation, exact HTTPS `/join#TOKEN` routing and matching Android `autoVerify`
filter. Custom-scheme links, existing native configuration and Firebase file
configuration are preserved. HTTPS accepts existing personal/circle token formats
and rejects unexpected hosts, ports, credentials, queries, path aliases and
malformed tokens. Cold/warm invitation events use the existing in-memory sign-in
continuation. Server invitation eligibility, expiry and consent are unchanged.

- `tests/mobile-invitation-links.test.ts`: **25/25 PASS**, including existing
  custom-scheme controls and new URL/host/native-config boundaries.
- `tests/mobile-invitation-events.test.mjs`: **3/3 PASS**, cold/warm SDK event
  handling, invalid-host rejection, explicit clear and delayed-unmount safety.
- Actual `expo config --type public --json`: **PASS**, synthetic domain
  `circleup.example`, package `com.anonymous.circleup`, `autoVerify=true`, exact
  HTTPS `/join` filter. Initial TS-helper resolution failure was corrected with
  a shared JS helper/type declaration. Generated output is ignored under `.tmp`.
- Lint and server/mobile type checks **PASS**. No APK build, native device-state
  change, live invitation, environment/container/database or volume mutation.

**NOT TESTED:** public-domain verification and physical Android cold/warm routing.
The real domain, association file with approved signing SHA-256 fingerprint,
Mohan's authorized build and device acceptance remain external requirements.
The mobile README provides the exact setting and manual example-host checklist.
Android's forced `approved` state must not be reported as domain `verified`:
[official verification guide](https://developer.android.com/training/app-links/verify-applinks).

No migration, new dependency, server contract or automatic delivery is added.
Local ignored lesson: `learning/mobile/01-https-invitations.md`. Hosted CI and
independent review remain pending a PR after N1 merges.

## Release recovery - 30 December

N1 is merged. The original branch is retained at `ea96da3`; publication branch
`feat/pavi-https-invites-release` replays that implementation onto release
`03bbf674a87ddc6caa3ac8bcaad70cb439486fd2` without source conflicts. Its 28 focused
URL/configuration/event tests passed. Public-domain association and physical
device acceptance remain unverified; a merged design does not change those gates.
