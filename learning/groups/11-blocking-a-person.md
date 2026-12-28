# 11 · Blocking a person

Previous: [School expense context](10-school-expense-context.md) · [Index](README.md)

A member can block another person from one of their circles.

## Before and after

| Before | Now |
| --- | --- |
| Any member could call any other one-to-one | A block stops one-to-one calls in both directions |
| Everybody received every circle notification | A block hides notifications caused by that person |
| Leaving the circle was the only way out | Both stay in the circle, and the other person is not told |

Ben blocks Ana in "Hikers". Ana can still post events and share a location. Cam gets those notifications and Ben does not. If Ana tries to call only Ben, the app says "You cannot call this person one-to-one". If Ben tries to call only Ana, Ben sees the same sentence.

## Why Groups owns the list

Calls and Notifications already ask Groups about members before they act. The block travels inside those two questions, so neither service needs a copy that could be out of date.

| Question | Added to it |
| --- | --- |
| Calls: may this person be called? (`CheckMembership`) | `other_user_id`, the caller |
| Notifications: who should receive this? (`ListEligibleGroupMembers`) | `caused_by`, the person behind it |

## The code

From [blocks.ts](../../services/groups/src/blocks.ts):

```sql
INSERT INTO member_blocks(blocker_id,blocked_id)
SELECT $1,$2 WHERE EXISTS (
  SELECT 1 FROM memberships mine JOIN memberships theirs ON theirs.group_id=mine.group_id
  WHERE mine.user_id=$1 AND theirs.user_id=$2
) ON CONFLICT (blocker_id,blocked_id) DO UPDATE SET created_at=member_blocks.created_at
```

- `INSERT … SELECT … WHERE EXISTS` inserts one row only if the two people share a circle, now or in the past. Otherwise no row is written and the answer is `404`.
- `ON CONFLICT … DO UPDATE` writes the old value back. It changes nothing, but the row counts as touched, so pressing Block twice is a success and not a `404`.

From the member list in [membership.ts](../../services/groups/src/membership.ts):

```sql
AND NOT EXISTS (
  SELECT 1 FROM member_blocks b
  WHERE b.blocker_id=m.user_id AND b.blocked_id=$5::uuid
)
```

Only people who blocked *the person behind the notification* are left out. The direction matters: if Ben blocked Ana, Ana still receives what Ben causes.

For calls both directions count, and [Calls](../../services/calls/src/routes.ts) gives one answer for both. Two different answers would show Ana that Ben blocked them.

## Limits

- Group calls still ring for everybody, and both people can join them.
- Reminders before an event come from nobody, so they are not hidden.
- Messages already in the inbox stay there.
- Blocks are not listed in "Download my data". They are erased with either account.

## Check it

`tests/arrival-live.test.ts` blocks and unblocks with real services. `tests/calls-db.test.ts` checks both call directions.

**Exercise:** Ben unblocks Ana. Which rows change, and does Ben now see the announcements missed in between?

**Interview question:** why must the call refusal be the same in both directions?

Next: [12. Circles in organizations](12-organization-circles.md).
