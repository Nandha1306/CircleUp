# Location learning guide

This area covers location consent, share duration, point expiry and local feature policy.

Start from the [service source](../../../services/location) and the [HTTP contract](../../../docs%20v2/openapi.json). Read the actual implementation before writing a lesson; contract entries may describe future behavior.

## Lesson index

Read [14: A teacher sees a class](14-teacher-sees-a-class.md) for who may see a student's
position, the parent's choice and the limits.

Read [13: Arrival alerts, consent and inbox handoff](13-arrival-alerts.md) for the
branch-local web consent UI, server evaluation, event contract, migrations and current
delivery limits.

For the A05 changes, read [09: transactional producer and verified member access](../realtime/09-producers-and-member-access.md), then [10: signed-in screens, code and logic](../realtime/10-member-screens-and-verification.md). These explain the actual changed source, migrations, commands, failure paths and exercises without duplicating the shared flow.

## Verification boundary
For A06's real admin scopes, audit identity and selective policy invalidation, read [11: live revocation and TLS](../realtime/11-live-revocation-and-tls.md).


This initial index does not certify feature completion or test results. Each lesson must name what was implemented, what was verified and any remaining fixtures or limitations.


The [scoped policy lesson](../../shared/02-scoped-policy-and-client-flow.md)
explains migration 004, inherited views, history/rollback and conditional JSON
snapshots. [Live policy recovery](../realtime/12-policy-invalidation.md) traces
disable/enable invalidation through the existing owner stream.
