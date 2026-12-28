# Groups learning guide

This area covers group creation, memberships, invitations and local group policy.

Read [scoped owner policies](../../shared/02-scoped-policy-and-client-flow.md)
for migration 005, group status/join enforcement, audit, rollback and conditional
snapshot reads. Continue to [live policy recovery](../realtime/12-policy-invalidation.md).

Start from the [service source](../../../services/groups) and the [HTTP contract](../../../docs%20v2/openapi.json). Read the actual implementation before writing a lesson; contract entries may describe future behavior.

## Lesson index

For the additive Membership currency field and caller compatibility, read
[02: stored currency in the membership RPC](../../groups/02-membership-currency.md).

For Admin Groups listing, disable/restore moderation, audit logging, and idempotency, read
[03: Admin Groups Management](03-admin-groups.md). It also explains exact
microsecond pagination cursors and the current disabled-group behavior.

For the A05 changes, read [09: transactional producer and verified member access](../realtime/09-producers-and-member-access.md), then [10: signed-in screens, code and logic](../realtime/10-member-screens-and-verification.md). These explain the actual changed source, migrations, commands, failure paths and exercises without duplicating the shared flow.

For A06 membership TLS configuration and verification, read [11: live revocation and TLS](../realtime/11-live-revocation-and-tls.md).

## Verification boundary

This initial index does not certify feature completion or test results. Each lesson must name what was implemented, what was verified and any remaining fixtures or limitations.


- [04: Circle link, renaming and deleting](04-circle-link.md)
