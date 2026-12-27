# Organization circle implementation review — 27 December 2026

Recorded 2026-12-27T07:58:41.624743+00:00 against release `c8feee25aad43b41646aad8dc5dfe6918c799699`.

## Implemented

- Preserved the six original partial files and completed the existing
  `feat/organization-circles` branch. No running runtime was restarted or migrated.
- Approved rule: global admins can attach/move/detach existing circles; region
  admins need `groups.moderate` in both source and destination regions.
  Moves incompatible with destination member count or Identity age eligibility
  are rejected before writing. Destination organization comes from Admin metadata.
- Transactional assignment, audit reason, idempotent replay, membership revision
  and `organization_changed` outbox invalidation. Organization UUIDs normalize
  before retry hashing and storage.
- Opt-in Admin metadata RPC with client mTLS and Groups fingerprint allowlist;
  deployed Groups uses that private lookup. Local composition injects the
  actual Admin catalog behind the same interface without opening a new public RPC.
- Admin dialog and active school student list. Both the organization and each
  circle's actual region are checked against read grants. Owners are excluded
  from student rows; no email, birth date, location or tracking information.

## Verification and limits

`pnpm typecheck`, `pnpm lint` and `pnpm contracts` PASS; contracts validated
126 paths, 30 examples and resolved RPC types. Focused root review checked
authorization, same-key retries, destination checks, private metadata and
student data minimization. Added assignment/idempotency, cross-region denial,
size and age regression cases to required CI. They were not run locally.

No extra acceptance tests, browser rehearsal, native build, production sender,
database migration or certificate change was performed. UI screenshots and
live integration acceptance remain deferred under the requested testing pause.
Hosted CI and peer approval are required before merge; this is not a completed
production acceptance claim.

The student list has an explicit 5,000-row cap with a truncation flag. Admin
organization metadata is a request-time snapshot; it does not automatically
migrate circles if an operator changes organization regions later. Deploying
the new RPC requires its own endpoint, client certificates and allowlist.

## Related resumed work

- [PR #146](https://github.com/Nandha1306/CircleUp/pull/146): Android inbox push
  and explicit custom-scheme invitation links. Current head `b7077bd` has all
  17 required hosted checks green. Firebase credentials/native configuration,
  a later authorized build/device pass and HTTPS domain association remain
  prerequisites. APNs and full-screen closed-call ringtone are not in this
  Android inbox increment.
- [PR #147](https://github.com/Nandha1306/CircleUp/pull/147): invitation emails
  and verified-recipient review. Head `9fb5fde` has all 17 checks green. The
  invitation worker is isolated from OTP rows and existing stream cursors.
  Brevo credentials, verified sender, web origin and provider acceptance remain
  external gates. Lost-response provider deduplication is unverified.
- Existing PRs #139–#145 contain other completed work and were not duplicated
  or merged. Parent notification locks remain explicitly deferred by Pavi;
  phone-number verification/SMS, Teacher Tracking and production Arrival
  enablement were not implemented by this resumption.

All three features keep production activation separate from code publication.
Original worktrees, unrelated dirty/staged files and three stashes are preserved.
Only read-only container inspection was used; the existing database/Valkey
containers were not stopped, reset or replaced.
