# 03 · Letting approved teens join a circle

Previous: [Stored currency](02-membership-currency.md) · Next: [A parent approves a circle](04-parent-approves-a-join.md) · [Index](README.md)

## Before and after

Before, the Groups policy refused any joining age below 18. After this change an administrator may choose 13 or higher. **The default is still 18**, so nothing changes until an administrator edits the policy.

From [policies.ts](../../services/groups/src/policies.ts):

```ts
// Under-18 members are safe here because Identity gives a normal login only after a parent approves.
const YOUNGEST_JOIN_AGE = 13;
```

```ts
joinAgeMin < YOUNGEST_JOIN_AGE || joinAgeMax < joinAgeMin || joinAgeMax > 120) return fail(400);
```

`||` means "or". If any one of these is true, the edit is refused with 400. Saving 12 fails and saving 13 works.

## Why is there no parent check here?

Groups never receives a request from a teen who is still waiting. Identity gives that teen a different kind of token, and Groups refuses it with 401 before any group rule runs. See [teens and parent approval](../services/identity/14-teens-and-parents.md).

| Moment | Answer when the teen joins |
| --- | --- |
| Parent has not answered | 401 from the login check |
| Parent approved, joining age is 18 | 403 from the age check |
| Parent approved, joining age is 13 | 202, the parent must also approve this circle ([lesson 04](04-parent-approves-a-join.md)) |
| Parent withdrew later | 401 again, even in circles already joined |

The membership row stays after withdrawal. The teen has no access while waiting, and gets the same circles back if a parent approves again.

## To let teens in

1. In the admin Identity policy, set the minimum registration age, for example 13.
2. In the admin Groups policy, set the minimum joining age to the same number.

Both steps are needed. No migration is needed: the old `group_policy` table still has an 18 check, but only `group_scoped_policy` is read.

## Tests

- [integration.test.ts](../../services/groups/src/integration.test.ts): 12 is refused and 13 is saved.
- [a05-complete.test.ts](../../tests/a05-complete.test.ts): the four moments above, except the 403 row, with the real Identity and Groups services.

Exercise: why would hiding the option in the admin screen not be enough to stop someone saving 12?
