# 04 · A parent approves a circle

Previous: [Teen joining age](03-teen-joining-age.md) · [Index](README.md) · Next: [The parent dashboard](05-parent-dashboard.md)

Task: APP-US-010, approve a group join.

## Before and after

Before, a teen whose *account* was approved could join any circle. The parent did not know. Now each circle needs its own yes.

| Person | Accepts an invitation | Result |
| --- | --- | --- |
| Adult | `204` | Member at once |
| Under 18 | `202 {"status":"waiting_for_parent"}` | A request is saved. Not a member yet. |

`202 Accepted` is the HTTP way to say "I received this, but it is not finished".

## The story with real values

1. Mia (15) accepts an invitation to *Weekend crew*. Groups saves a row in `group_join_approvals` with status `pending`.
2. Her father opens his circles screen. `GET /v1/groups/join-approvals` returns the request under `items`.
3. He presses Approve. `POST /v1/groups/join-approvals/{approvalId}` with `{"decision":"accept"}` makes Mia a member.
4. Mia's own screen shows "Waiting for your parent to approve" from the `mine` list until then.

## How does Groups know who is under 18?

It does not know the age. It asks Identity, which answers only yes or no. From [eligibility.ts](../../services/groups/src/eligibility.ts):

```ts
if (error || !result || result.policyVersion !== version || result.parentApprovalRequired === undefined)
  return reject(unavailable());
resolve({ eligible: result.eligible === true, needsParent: result.parentApprovalRequired });
```

Look at `=== undefined`. An older Identity does not send this answer at all. If we treated "no answer" as "no parent needed", a teen could join without a parent during an upgrade. So we stop with 503. In [internal.proto](../../docs%20v2/internal.proto) the field is marked `optional`, because without that word a missing value and `false` look the same.

**Upgrade order:** start the new Identity before the new Groups.

## Choosing what happens after "accept"

From [actions.ts](../../services/groups/src/actions.ts):

```ts
const join = await eligible(u, policy);
if (!join.eligible) fail(403);
await requireSeat(db, id, u.id, policy);
needsParent = join.needsParent;
if (needsParent) await askParent(db, id, u.id);
else await addMember(db, id, u.id);
```

The age and seat checks run first, so a parent is never asked about a circle the teen could not join. The invitation is used up in both cases, so nobody else can use it while the parent thinks.

The shared steps `requireSeat` and `addMember` moved to [joining.ts](../../services/groups/src/joining.ts), because a parent's approval needs exactly the same rules.

## Who may answer?

From [approvals.ts](../../services/groups/src/approvals.ts):

```ts
// Strangers get the same answer as for an unknown id.
if (!found || !children.some(child => child.id === found.user_id)) fail(404);
```

`children` comes from Identity at that moment through `ListChildren`. `some` returns true if at least one item matches. A parent who withdrew their link is no longer in the list and cannot answer.

Then the approval checks the rules **again**:

```ts
// Days may have passed since the invitation, so check age and seats again.
const policy = await joinPolicy(db, group);
if (!(await options.eligible({ id: found.user_id }, policy)).eligible) fail(403);
await requireSeat(db, group.id, found.user_id, policy);
await addMember(db, group.id, found.user_id);
```

A waiting request does **not** hold a seat. If the circle fills up first, approving gives 409 and the request stays open.

## Tapping twice

`lock(db, ...)` lets one answer run at a time for a group. The second tap then reads `approved` and stops:

```ts
if (approval.status === wanted) return;
if (approval.status !== 'pending' || !approval.open) fail(409);
```

The same answer again is fine (204). A different answer is refused (409).

## The screen

[JoinApprovals.tsx](../../packages/groups-ui/JoinApprovals.tsx) is part of the shared circles screen, so web and mobile use the same code. It shows nothing when there is nothing to answer.

## Limits

- **No notification.** The parent sees the request when they open or refresh the circles screen. A push or email should replace this when notifications are ready.
- Requests close after **7 days**. The teen then needs a new invitation.
- The approval is for **joining** only. A teen can still create a circle. To take a teen out later, see [lesson 05](05-parent-dashboard.md).
- If the teen turns 18 while waiting, the parent can no longer answer, and the teen needs a new invitation.
- Teens who were already members stay members.

## Tests

- [integration.test.ts](../../services/groups/src/integration.test.ts): waiting, outsiders, three taps at once, decline, expiry and a full circle.
- [eligibility.test.ts](../../services/groups/src/eligibility.test.ts): an older Identity is refused.
- [a05-complete.test.ts](../../tests/a05-complete.test.ts): the whole journey with the real Identity and Groups services.

Troubleshooting: 503 when joining usually means Identity is older than Groups or cannot be reached. `relation "group_join_approvals" does not exist` means migration 006 is missing; run `pnpm groups:migrate`.

Exercise: a request should hold a seat for one hour. Which function changes, and what new problem appears for other people?

Interview questions:

- Why return 202 instead of 204?
- Why is a missing answer not the same as `false`?
- Why check age and seats twice?
