# 02. Database and one call per group

Previous: [Overview](01-overview.md) · [Index](README.md) · Next: [Start and join](03-start-and-join.md)

Calls has its own database (`circleup_calls`). It never reads another service's
tables. Migrations: [001_calls.sql](../../../services/calls/migrations/001_calls.sql),
[002_policy.sql](../../../services/calls/migrations/002_policy.sql),
[003_event_outbox.sql](../../../services/calls/migrations/003_event_outbox.sql).

| Table | Holds |
| --- | --- |
| `calls` | one row per call: status, starter, cap, expiry, end reason |
| `call_participants` | who joined; `left_at` empty means still in the call |
| `call_receipts` | retry keys (never tokens) |
| `call_scoped_policy`, `_history`, `call_policy_receipts` | policy |
| `call_event_outbox` | events waiting to be published |

## The rule the database itself enforces

```sql
-- The database itself guarantees at most one live call for each group.
CREATE UNIQUE INDEX calls_one_live_per_group ON calls(group_id) WHERE status <> 'ended';
```

A **partial unique index** is a uniqueness rule that applies only to some rows.
Here: among rows whose status is not `ended`, `group_id` may appear once. Ten
old ended calls are fine; two live calls are impossible, even if the code had a
bug or two copies of the service raced.

## Why `max_participants` and `expires_at` are stored on the call

They are a **snapshot** of the policy at start time. If an admin lowers the
limit later, running calls keep the rules they started with.

## Status values

`ringing` (created, fewer than two people have joined) → `active` → `ended`.
`ringing` can also go straight to `ended`.

Previous: [Overview](01-overview.md) · [Index](README.md) · Next: [Start and join](03-start-and-join.md)
