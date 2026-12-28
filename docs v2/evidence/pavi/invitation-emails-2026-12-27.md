# feat(groups): deliver email invitations with verified recipient review

Recorded 2026-12-27T07:29:15.718747+00:00 on feature branch `feat/invitation-emails`.

Existing invitation email partial implementation was resumed. Groups queues ID-only invite events transactionally; a Notifications-only mTLS lookup resolves current open invitation content immediately before sending. Signed-in recipients review and accept/decline their own verified-email invitations using shared age/parent checks. Circle/address daily caps and shared web/mobile UI are present.

Root review corrected worker isolation: the new worker reads only groups.events using notifications-invite-emails-v1 and claims only invite.created delivery rows. It does not claim pending OTP jobs or existing consumer cursors. Real mail requires explicit GROUPS_INVITE_EMAILS=1 plus Brevo configuration; a key alone does not enable it. Local default is synthetic example.test delivery.

Static checks: root/mobile TypeScript PASS, ESLint PASS, contracts PASS (125 paths/30 examples), diff whitespace PASS. CI privacy tests added. Extra local tests, browser rehearsals and app builds were not run at the user's request. Mandatory hosted CI and peer approval remain required.

Blocked: Brevo credentials/verified sender and approved web origin, deployment mTLS allowlist and provider acceptance. Stable delivery keys/receipts prevent repeated database scheduling, but provider deduplication after a lost Brevo response is unverified; no exactly-once email claim. Upgrade legacy unfiltered delivery workers before enablement. No live runtime/stream/database migration was changed.

Status: implemented locally, static checks verified; draft publication/review and mandatory CI are separate gates.


## Brevo configuration preparation follow-up

Resumed existing PR #147 from `9fb5fde` against release
`c8feee25aad43b41646aad8dc5dfe6918c799699`; no duplicate implementation or PR.

- Prepared a dedicated Git-ignored `.env.invitation-email.local` in the invitation
  worktree, with inheritance removed and access restricted to the current Windows
  operator and SYSTEM. The operator entered credentials locally. No value was
  requested in chat, printed, copied into this record or staged. Existing demo,
  Identity and worker configuration files were unchanged.
- Added `pnpm notifications:invites:config`: it parses that file explicitly rather
  than inheriting process environment values, calls the real adapter validation,
  checks the HTTPS member origin and emits fixed status/missing names only. It
  does not call send, fetch, a database, or a worker. The operator-authorized run
  returned exit 0 and **Local invitation configuration syntax: READY**. This is
  not a provider authentication or verified-sender assertion.
- Static review confirmed Groups' allowlisted mTLS recipient resolution, verified
  session-email binding on invitation responses, current open/unexpired/enabled
  checks, delivery-time expiry checks, receipt uniqueness by event and logical
  invitation, and an invitation-only consumer group/receipt claim. Identity direct
  OTP delivery and its key remain unchanged. Shared Brevo account quotas and sender
  reputation still require coordinated rollout; separate keys do not isolate them.
- Confirmed retry defect: permanent Brevo errors had been terminal for OTP only.
  Invitation deliveries now also stop on explicit `retryable: false`; network,
  timeout, 429 and 5xx failures retain the bounded retry behavior. Updated the
  existing regression to cover permanent invitation and transient failures.
- Local `pnpm typecheck`, `pnpm lint` and `git diff --check` PASS. No local functional
  tests, acceptance tests, APK builds, migrations or runtime restarts were run.
  Mandatory hosted checks for this update are recorded on PR #147.

Remaining gates: provider authentication/sender and sending-domain verification,
account capacity and deployment permissions; approved target Notifications database,
Valkey and Groups mTLS endpoint/certificate allowlist; deployment migration/worker
coordination; explicit real-email authorization and later provider acceptance.
The correlation header does not establish provider-enforced deduplication after
an ambiguous timeout. No exactly-once external email claim is made.

Latest release/task review found the other resumed features already published in
#139-#148. They were not reimplemented. Firebase/native configuration, trusted link
domain association, physical-device acceptance, phone verification/SMS decisions
and service-owner/deployment approval remain dependencies. Parent notification
locks and Teacher Tracking stay deferred. No production Arrival setting changed.
