# Media learning guide

This area covers album metadata, quota reservation, uploads, private storage and image processing.

Start from the [service source](../../../services/media) and the [HTTP contract](../../../docs%20v2/openapi.json). Read the actual implementation before writing a lesson; contract entries may describe future behavior.

## Lesson index

Detailed lessons are pending. Add numbered lessons alongside changes, following [the lesson structure](../../HOW-TO-LEARN.md). Explain each meaningful file/function, the request and data flow, errors, configuration, tests and an independent modification exercise.

## Verification boundary

This initial index does not certify feature completion or test results. Each lesson must name what was implemented, what was verified and any remaining fixtures or limitations.


Read [scoped policies and snapshots](../../shared/02-scoped-policy-and-client-flow.md)
for migration 006, history/rollback, inherited version guards and ETag reads.
[Live policy recovery](../realtime/12-policy-invalidation.md) explains album
disable/enable updates and the shared web/native lifecycle.
