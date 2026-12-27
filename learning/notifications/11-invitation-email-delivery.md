# 11. Group invitation email delivery

[Previous](10-activity-notices.md) · [Index](README.md)

## Before and after

| Before | Now |
| --- | --- |
| Groups saved email invitations but sent no mail | Groups writes a token-free invite.created outbox event in the invite transaction |
| The mail worker had no invitation content resolver | Notifications asks the Groups mTLS RPC for the current address and circle name immediately before delivery |
| A recipient needed the bearer link | A verified signed-in recipient can review an open invite under My circles |

The public contract lives in openapi.json, the private RPC in internal.proto, and the migration adds the email queue timestamp and lookup indexes.

## Trace one invitation

Groups calls queueInviteEmail() after inserting an email invite. It counts recent queued emails while holding an advisory transaction lock for the recipient. If both daily limits allow the send, it records the queue timestamp and writes an event with the group and invite ids. This keeps the event safe to publish while ensuring the mail job is recoverable after a restart.

Notifications validates the event, records its delivery receipt once, then resolves the letter. The important flow is:

~~~ts
const invite = await find(job.reference_id);
if (!invite) return undefined;

return {
  recipient: invite.recipient,
  subject: 'You have a CircleUp invitation',
  text: 'Open the member site and sign in with this email address.',
  expiresAt: Date.parse(invite.expiresAt),
};
~~~

The real source uses the full safe message in services/notifications/src/invite-emails.ts. Returning undefined means the invitation expired, was answered or the circle closed after queuing, so no stale email is sent. The mail provider key is based on the stable invite id, which is supplied to the provider on retries. Brevo currently receives it as a custom header; provider-enforced deduplication after a lost response is not verified, so exactly-once external email is not claimed.

## Private address lookup

The event does not include an email address or link. Notifications authenticates with its client certificate when calling GetInviteEmail. Groups checks that certificate against the configured allowlist, validates the invite UUID, and returns the address only for a queued, open, unexpired email invitation in an enabled circle. The RPC is deliberately just in time: after resolving the address, the worker sends the email immediately and does not persist the address in its receipt.

## Signed-in invitation list

GET /v1/groups/invites/mine takes no address from the request. The authenticated actor contains the verified email from the member session. The query returns only matching email invites that are still open, and hides a circle when the account is already an active member.

Accept and decline by invite id reuse the link route's answerInvite() function. That function applies current age rules, checks the seat limit, and creates parent approval when needed. The route locks the circle and invite first, so a simultaneous answer cannot consume the same invite twice. Repeating the same answer remains safe.

## Limits and operations

The defaults are 20 invitation emails per circle per rolling 24 hours and 5 per recipient across circles. Owners see queued, limit_reached or off in the UI. Local development captures demo-address mail in the local mailbox. Production delivery requires Brevo credentials, a valid sender and an HTTPS MEMBER_WEB_ORIGIN; configuring these values is a deployment step outside this branch's code completion.

The standalone worker is available through pnpm notifications:invites, and its bundled entry is included in the Notifications image. The local app starts its own invitation stream loop and closes the gRPC client on shutdown.

## Verification

The invitation changes were reviewed in this worktree. TypeScript, lint and contract checks are the checks run for this increment; no integration or full test suite was run.

## Practice

1. Why does the event carry inviteId rather than the email address or private link?
2. What does returning undefined from the letter resolver do when an invite is answered before the mail worker reaches it?

## Worker ownership and release gate

Invitation delivery uses its own `notifications-invite-emails-v1` consumer
group on `groups.events`, and claims only `kind='invite.created'` delivery rows.
It neither reads Identity's stream nor suppresses pending OTP deliveries.
Upgrade every delivery consumer before enabling invitation emails; a legacy
unfiltered worker must not compete for the invitation rows.

Root review found and corrected the partial implementation's use of the shared
stream group and unfiltered claim. Mandatory static checks were rerun; local
tests and real-provider acceptance remain deferred at the user's request.

The local launcher defaults `GROUPS_INVITE_EMAILS` to `local` even if a Brevo
key is present. Only synthetic `example.test` mailbox delivery is available
by default. Real addresses require an explicit `GROUPS_INVITE_EMAILS=1` plus
the existing Brevo sender configuration; no live runtime was changed here.
