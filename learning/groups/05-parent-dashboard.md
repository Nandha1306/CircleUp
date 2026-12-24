# 05 · The parent dashboard

Previous: [A parent approves a circle](04-parent-approves-a-join.md) · [Index](README.md) · Next: [Real member names](06-real-member-names.md)

Task: APP-US-009, parent dashboard. The tracker gives only a title, so the rules below are our proposal.

## Before and after

| Before | Now |
| --- | --- |
| A parent could only answer requests | A parent also sees every circle each linked teen is in |
| A parent could not take a teen out | A parent can, unless the teen owns the circle |
| No page for parents | A **Family** page on web, and a section under Groups on mobile |

## The flow

Say Asha is the parent of Ravi, and Ravi is in "Football team".

1. Asha opens Family. The app calls `GET /v1/groups/children`.
2. Groups asks Identity: "who are Asha's teens?" Identity answers: Ravi.
3. Groups reads Ravi's circles from its own database and returns them.
4. Asha presses **Remove**, then **Yes, remove**. The app calls `DELETE /v1/groups/children/<Ravi>/groups/<Football team>`.
5. Ravi's membership becomes `removed`, and the other services are told.

Groups never stores who is whose parent. Identity owns that fact, so an ended link stops working at the next request.

## Reading: only what a parent needs

From [children.ts](../../services/groups/src/children.ts):

```ts
groups: (await listGroups(child.id)).items.map(group => ({
  id: group.id,
  name: group.name,
  status: group.status,
  memberCount: group.memberCount,
  role: group.ownerId === child.id ? 'owner' : 'member',
})),
```

- `map` turns each item of a list into a new item.
- `condition ? a : b` means "if the condition is true use a, else b".
- `listGroups` also returns `ownerId`, the id of another person. We could copy everything with `...group`, but then the parent would receive it, and any field added later too. Naming each field keeps it private.

`Promise.all` runs the lookup for every teen together and waits until all have finished.

## Removing: the order matters

```ts
if (!children.some(child => child.id === childId)) fail(404);
```

This comes first. A stranger gets 404, the same answer as for an unknown id, so they learn nothing about the teen.

```ts
if (!membership) fail(404);
// A repeated request finds the work already done.
if (membership.status !== 'active') return;
// A circle must always have an owner, so the teen hands it over first.
if (membership.role === 'owner') fail(409);
```

This part runs inside `transaction` after `lock`. A **transaction** makes all changes succeed or fail together. The lock lets one change run at a time for that circle, so two quick taps cannot both do the work.

The last step is `bump(db, group.id, childId, 'removed')`. It raises the membership revision and records an event, so Chat, Location and the others stop trusting the old membership.

## The screen

[Family.tsx](../../packages/groups-ui/Family.tsx) is shared by web and mobile. Each app passes its own `Button` and `Line`.

```tsx
const [confirming, confirm] = useState('');
```

`useState` remembers a value between draws of the screen. `confirming` holds the teen id and circle id waiting for a second press. Empty means nothing is waiting. One value is enough, because only one question can be open.

`embedded` is for mobile, where this sits below Groups. Groups already shows the requests there, so they are not repeated, and people without teens see nothing.

On web, [Workspace.tsx](../../packages/browser/Workspace.tsx) closes the page when you leave it, so each visit loads fresh data.

## A small fix in the teen's list

A teen could ask, be declined, and later ask again for the same circle. The list then showed "declined" beside "waiting". [approvals.ts](../../services/groups/src/approvals.ts) now hides an old answer when a newer request exists:

```sql
AND NOT EXISTS (SELECT 1 FROM group_join_approvals newer
  WHERE newer.group_id=a.group_id AND newer.user_id=a.user_id AND newer.created_at>a.created_at)
```

`NOT EXISTS` keeps a row only if the inner search finds nothing.

## Limits

- The dashboard shows circles only. Chats, location, photos and expenses are **not** shown to a parent.
- A parent cannot remove a teen from a circle the teen owns. The teen must hand it over first.
- The teen and the circle owner get no message explaining the removal.
- The page does not update by itself. Press **Refresh family**. Live updates can replace this when notifications are ready.
- A removed teen can be invited again, but the parent must approve again.

## Tests

- [integration.test.ts](../../services/groups/src/integration.test.ts): the list, strangers, an owned circle, removal, a repeated removal, and joining again.
- [a05-complete.test.ts](../../tests/a05-complete.test.ts): the list with the real Identity service, and empty after the link ends.

Troubleshooting: "No teens are linked" means Identity has no active link for this account. A 503 means Groups cannot reach Identity.

Exercise: show the date the teen joined each circle. Which query and which field list change?

Interview questions:

- Why does Groups ask Identity every time instead of saving the parent?
- Why does a repeated `DELETE` answer 204 and not an error?
- Why 404 and not 403 for a stranger?
