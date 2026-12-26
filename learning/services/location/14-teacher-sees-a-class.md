# 14 · A teacher sees a class: who may see what

Previous: [13 · Arrival alerts](13-arrival-alerts.md)

Next: [Realtime learning path](../realtime/README.md)

README: [Location learning index](README.md)

**APP-US-023 status: implemented locally.** The rules below run on the server and
are covered by a live test. Nobody has tried them on a real phone yet.

## Before and after

| Question | Before | Now, in a school class |
|---|---|---|
| Who sees a student who shares? | Every member of the class | The teacher who owns the class |
| Can a student under 18 share? | Yes | Only after a parent agrees, class by class |
| Longest share | The policy limit | The policy limit, and never more than 60 minutes |
| Sharing with the app closed (phone) | Allowed | Switched off |
| Arrival alerts | Allowed | Refused, because an alert tells the whole class |

Ordinary circles did not change. A **school class** is a circle that a teacher made
from an email list. Groups marks it with `groups.is_school`.

Students still choose. Nobody, including the teacher and the parent, can switch on
a student's location. A parent's yes only removes a barrier.

## The three services

One request needs facts from three places:

```text
Location: "Ben wants to send a position in class 9"
  ├─ asks Groups:   is Ben a member? is it a school class? did a parent agree?
  └─ asks Identity: is Ben an adult today?   (only when no parent agreed)
```

Each service answers only about data it owns. Location never receives a date of
birth, only yes or no.

## The rule for sending

In [`classes.ts`](../../../services/location/src/classes.ts):

```ts
async mayShare(userId: string, parentAgreed: boolean): Promise<boolean> {
  if (parentAgreed || this.adults.has(userId)) return true;

  const adult = (await this.status(userId)).adult === true;
  if (adult && this.adults.size < 10_000) this.adults.add(userId);

  return adult;
}
```

- `Promise<boolean>` means "a yes or no that arrives later". `await` waits for it.
- `this.adults` is a `Set`, a list without duplicates. It saves asking again,
  because an adult never becomes a child. "Not an adult" is **not** remembered,
  because that changes on a birthday.
- `=== true` matters. If Identity leaves the answer out, the value is `undefined`,
  and that must not count as yes.
- If Identity cannot be reached, the call fails and the position is refused.
  This is called **failing closed**.

[`routes.ts`](../../../services/location/src/routes.ts) runs this check before a
new share, a new pin **and every new position**. So a parent's "no" works in the
middle of a share. Stopping a share never needs a check.

## The rule for reading

```ts
const seesAll = !member.school ||
  (member.role === 2 && (await accounts.status(uid)).teacher === true);
const visible = (row: { userId: string }) =>
  owners.some(o => o.uid === row.userId) &&
  (seesAll || row.userId === uid || teachers.has(row.userId));
```

Read `||` as "or" and `&&` as "and". Role `2` is the owner of the circle.

| Viewer | Result |
|---|---|
| Teacher who owns the class | Everybody who shares |
| Owner who is no longer marked as a teacher | Only themselves |
| Student | Themselves, and the teacher if the teacher shares |

The rule filters on the server. Hiding a marker only on the screen would still send
the position to the classmate's browser, where anybody can read it.

## The parent's choice

[`children.ts`](../../../services/groups/src/children.ts) has two routes:

```text
PUT    /v1/groups/children/{childId}/groups/{groupId}/location   agree
DELETE /v1/groups/children/{childId}/groups/{groupId}/location   take it back
```

`PUT` means "make it so", and sending it twice gives the same result. A person who
is not this teen's approved parent gets 404, not 403, so they learn nothing about
the teen. The answer is stored in `class_location_consents`
([migration 010](../../../services/groups/migrations/010_class_location.sql)).

The parent finds the button in the Family screen, under each school class.

## Follow one example

1. Ben is 15 and presses share. No parent agreed, Identity says not an adult: **403**.
2. His parent opens Family and lets the teacher of Class 9 see Ben.
3. Ben presses share again: **201**. His position goes to the server.
4. The teacher opens the map and sees Ben. Ana, a classmate, does not.
5. The parent takes it back. The next position gets **403**, the share ends and the
   stored position is deleted.

## Limits

- Only the latest position is kept. There is no history to look back at.
- The general policy limit is 15 minutes unless an administrator raises it. The web
  page shares for 2 minutes at a time, the phone for 1 or 5.
- "Only while the app is open" is enforced by the app. The server cannot see whether
  a phone screen is on.
- If a teen leaves a class and joins it again, the earlier yes still counts until
  the parent takes it back. Deleting either account removes it.
- Every read of a class map asks Groups about each person who shares. Fine for one
  class. For hundreds of people sharing at once, add one call that answers for many.

## Check it

The test needs local PostgreSQL and Valkey, with the settings listed at the top of
[`arrival-live.test.ts`](../../../tests/arrival-live.test.ts):

```text
pnpm exec vitest run tests/arrival-live.test.ts
```

Without those settings the tests are skipped, which is not a pass.

| Problem | Look at |
|---|---|
| Student gets 403 | Is the student under 18 without a parent's yes? |
| Teacher sees nobody | Does the teacher still have the teacher mark? Did they create the class from an email list? |
| Location answers 503 | Can Location reach Groups and Identity? |

## Exercise

A school wants a second teacher in the same class to see students too. Which line of
the reading rule changes, and which service must know who the second teacher is?

## Interview question

**Why check on the server when the app already hides classmates?** Because the app
runs on the user's own device and can be changed. Only the server can decide what
leaves the server.
