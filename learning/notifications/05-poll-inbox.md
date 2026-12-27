# 05. Poll closure inbox notifications

Previous: [04. Group event announcements](04-announcements.md) · [Index](README.md) · Next: [06. Payment reminders](06-payment-reminders.md)

CU-075 completes in-app inbox notifications for closed polls. It consumes the
existing `poll.closed` event produced by [lesson 06](../events/06-poll-closing.md),
fetches current active members through Pavi's authenticated gRPC RPC from
[Groups lesson 09](../groups/09-eligible-member-list-rpc.md), and lets a member
open the exact circle and poll from either the web or mobile inbox.

## Before and after

| Before | After |
| --- | --- |
| `poll.closed` updated live views only | A dedicated consumer also writes one inbox row per current active member who has not muted the circle |
| Manual closer exclusion was unimplemented | `closedBy` is excluded when present; automatic closure (`closedBy: null`) has no closer to exclude |
| Members who muted the circle still got a closed-poll row | The insert skips them, as announcements and activity notices do |
| Forming circles returned no RPC recipients | The approved `include_forming: true` flag returns active members of non-disabled forming circles |
| Notifications had only `groupId` | Poll notifications include `pollId` and an **Open poll** button |
| Forming-circle members could not read closed poll results | Active members may read closed poll results only, while create and vote stay blocked |

## Schema and atomic deduplication

[Migration 005](../../services/notifications/migrations/005_poll_inbox.sql) adds a
receipt table and a nullable `poll_id` column:

```sql
CREATE TABLE poll_closure_receipts (
  envelope_id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  poll_id uuid NOT NULL,
  closed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, poll_id, closed_at)
);

ALTER TABLE notifications ADD COLUMN poll_id uuid CHECK (poll_id IS NULL OR group_id IS NOT NULL);
CREATE INDEX notifications_poll_target ON notifications(group_id, poll_id) WHERE poll_id IS NOT NULL;
```

The `CHECK` constraint enforces the invariant that a notification with a
`poll_id` always has a `group_id`. The `UNIQUE` constraint deduplicates the same
closure even if it arrives with a different envelope ID.

In [poll-inbox.ts](../../services/notifications/src/poll-inbox.ts),
`receivePollClosed` checks `poll_closure_receipts` **before** calling Groups so
that redelivering an already-processed event can still be acknowledged even if
the group was later deleted. When the closure is new, it inserts the receipt and
all inbox rows in one SQL statement:

```ts
const result = await db.query(`WITH receipt AS (
    INSERT INTO poll_closure_receipts(envelope_id,group_id,poll_id,closed_at)
    VALUES ($1,$2,$3,$4::timestamptz) ON CONFLICT DO NOTHING RETURNING group_id
  ), audience AS (SELECT DISTINCT unnest($5::uuid[]) AS user_id)
  INSERT INTO notifications(user_id,kind,title,group_id,poll_id)
  SELECT a.user_id,'poll.closed',$6,r.group_id,$7
  FROM receipt r CROSS JOIN audience a
  LEFT JOIN notification_preferences p ON p.user_id=a.user_id
  WHERE ($8::uuid IS NULL OR a.user_id <> $8::uuid)
    AND NOT COALESCE(r.group_id=ANY(p.muted_group_ids),false)`,
  [event.id, groupId, pollId, closedAt, members, title, pollId, closedBy]);
```

Using a Common Table Expression (`WITH receipt AS (...)`) makes the receipt and
all recipient inserts atomic. If two workers race, only one `INSERT ... ON
CONFLICT DO NOTHING RETURNING` produces a row, so the loser inserts zero
notifications. No email or push jobs are created.

### Skip members who muted the circle

Groups decides who is a current member. Muting is a Notifications setting, so it
is checked here, in the same SQL statement:

- `LEFT JOIN` keeps every member, even one who never saved preferences. For that
  member `p.muted_group_ids` is `NULL`.
- `r.group_id=ANY(p.muted_group_ids)` asks whether this circle is in the
  member's muted list. Comparing with `NULL` gives `NULL`, not `false`.
- `COALESCE(..., false)` turns that `NULL` into `false`, meaning "not muted".
  `NOT` then keeps the member.

Example: Ana muted this circle, Ben muted a different one and Cam has no saved
preferences. An automatic closure inserts rows for Ben and Cam only.

The receipt is saved even if everyone muted the circle. If Ana unmutes later, a
redelivery finds the receipt and adds nothing, so she never gets a late notice.
Rows written before this rule existed are not removed.

[poll-inbox-db.test.ts](../../tests/poll-inbox-db.test.ts) checks these cases on
PostgreSQL. Set `CU059_TEST_URL` to a disposable database, then run:

```bash
pnpm exec vitest run tests/poll-inbox-db.test.ts
```

Without that variable the tests are skipped, not passed. The CI step
**Announcement and closed-poll inbox** sets it.

## Authenticated member lookup and standalone worker

[EligibleMembersGrpc](../../services/notifications/src/eligible-members-grpc.ts)
connects over mutual TLS (mTLS) to `MembershipService.ListEligibleGroupMembers`
with `include_forming: true`. It fetches every page before fan-out, enforces a
10-second total deadline, validates every UUID, and rejects cursor loops or
oversized cursors.

The standalone worker entrypoint is
[poll-inbox-worker.ts](../../services/notifications/src/poll-inbox-worker.ts).
The Notifications HTTP server does **not** start this consumer. Run it
independently using:

- Local script: `pnpm notifications:polls`
- Docker image: `node poll-inbox-worker.mjs`

Required environment variables:

- `DATABASE_URL` — Notifications PostgreSQL database
- `EVENTS_VALKEY_URL` — Valkey stream URL (`rediss://` in production)
- `GROUPS_MEMBERSHIP_ADDRESS` — Groups gRPC `host:port`
- `GROUPS_MEMBERSHIP_TLS_DIR` — directory with `ca.pem`, `cert.pem`, and `key.pem`

The Notifications Dockerfile bundles `poll-inbox-worker.mjs` and copies
`docs v2/internal.proto`, `docs v2/valkey-events.schema.json`, and
`services/notifications/migrations` so runtime file reads succeed in production.

## Exact poll navigation and forming-circle reads

Both OpenAPI (`Notification.pollId`) and the mobile API parser expose optional
`pollId` only when paired with a valid `groupId` UUID.

- **Web**: [Inbox.tsx](../../apps/web/features/notifications/Inbox.tsx) shows
  **Open poll** and calls `navigate('Groups', { groupId, pollId })`.
  [Workspace.tsx](../../packages/browser/Workspace.tsx) attaches an incrementing
  `requestId` in `WorkspacePollTarget` so reopening the same notification works
  after returning to the list. [RealtimeMemberApp.tsx](../../apps/web/RealtimeMemberApp.tsx)
  passes it into [Groups.tsx](../../packages/groups-ui/Groups.tsx), which
  forwards `initialPollId`, `initialPollRequest`, and `readOnly` to `Polls`.
- **Mobile**: [MobileInbox.tsx](../../apps/mobile/features/auth/MobileInbox.tsx)
  shows **Open poll**, ignores stale responses across unmounts/session changes,
  and notifies [LoginShell.tsx](../../apps/mobile/features/auth/LoginShell.tsx).
  `LoginShell` validates UUIDs, clears targets on sign-out or ordinary
  navigation, and passes the target to
  [GroupScreen.tsx](../../apps/mobile/features/shell/GroupScreen.tsx), which
  opens the `polls` tab and forwards props through
  [ConnectedPolls.tsx](../../apps/mobile/features/shell/ConnectedPolls.tsx).
- **Forming-circle read-only path**: In
  [routes.ts](../../services/events/src/routes.ts),
  [poll-routes.ts](../../services/events/src/poll-routes.ts), and
  [polls.ts](../../services/events/src/polls.ts), current active members of a
  non-disabled forming circle may call `GET /polls` and `GET /polls/:pollId`
  for **closed** polls only. Creating polls and voting still require
  `groupFeaturesAvailable`, and outsiders or disabled circles remain denied.
  Both web and mobile `GroupPolls` hide **New poll** when `readOnly` is true.

## Limitations and pending verification

- No email or push notification delivery is performed.
- Old polls that expired before poll-closing deployment still close silently
  without emitting `poll.closed`.
- Physical-phone acceptance for mobile inbox navigation requires an authorized
  Android device and remains pending.

## CI fixture maintenance

The live Notifications acceptance fixture applies `005_poll_inbox.sql` before
reading inbox responses because those queries now select `poll_id`. A fixture
with only the earlier schema returns a database error instead of an inbox page.
