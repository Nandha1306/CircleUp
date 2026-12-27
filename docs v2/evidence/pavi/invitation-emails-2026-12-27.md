# feat(groups): deliver email invitations with verified recipient review

Recorded 2026-12-27T07:29:15.718747+00:00 on feature branch `feat/invitation-emails`.

Existing invitation email partial implementation was resumed. Groups queues ID-only invite events transactionally; a Notifications-only mTLS lookup resolves current open invitation content immediately before sending. Signed-in recipients review and accept/decline their own verified-email invitations using shared age/parent checks. Circle/address daily caps and shared web/mobile UI are present.

Root review corrected worker isolation: the new worker reads only groups.events using notifications-invite-emails-v1 and claims only invite.created delivery rows. It does not claim pending OTP jobs or existing consumer cursors. Real mail requires explicit GROUPS_INVITE_EMAILS=1 plus Brevo configuration; a key alone does not enable it. Local default is synthetic example.test delivery.

Static checks: root/mobile TypeScript PASS, ESLint PASS, contracts PASS (125 paths/30 examples), diff whitespace PASS. CI privacy tests added. Extra local tests, browser rehearsals and app builds were not run at the user's request. Mandatory hosted CI and peer approval remain required.

Blocked: Brevo credentials/verified sender and approved web origin, deployment mTLS allowlist and provider acceptance. Stable delivery keys/receipts prevent repeated database scheduling, but provider deduplication after a lost Brevo response is unverified; no exactly-once email claim. Upgrade legacy unfiltered delivery workers before enablement. No live runtime/stream/database migration was changed.

Status: implemented locally, static checks verified; draft publication/review and mandatory CI are separate gates.
