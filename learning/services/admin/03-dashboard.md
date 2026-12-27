# 03. The admin dashboard

Previous: [Recommended places, regions and organizations](02-places-and-regions.md) · [Index](README.md)

Dashboard is the first page of the admin site. It shows how many accounts, circles, open reports and calls there are. It shows numbers only, never a name or an id.

## Before and after

| Before | Now |
| --- | --- |
| The admin site opened on the Identity settings | It opens on Dashboard |
| Knowing "how many circles?" meant paging through a list | One request returns the numbers |
| Each status rule for a circle was written twice in SQL | One constant, `GROUP_STATUS`, is shared by the list, moderation and totals |

## Four services, four questions

Each service owns its database, and no service reads another one's. So there is no single "dashboard" request. The page asks four times:

| Card | Request | Permission | What is counted |
| --- | --- | --- | --- |
| Accounts | `GET /v1/admin/totals/accounts` (Identity) | `users.read` | `active` and `suspended`, as on the Users page |
| Circles | `GET /v1/admin/totals/groups` (Groups) | `groups.read` | `forming`, `active`, `disabled`, as in Group Moderation |
| Reports | `GET /v1/admin/totals/reports` (Admin) | `reports`, global only | `open` |
| Calls | `GET /v1/admin/totals/calls` (Calls) | `calls` | `startedToday` and `activeNow` |

No new permission was added. Whoever may already read the list may see its total.

## One answer, traced

Ravi may read circles in India only. India has 8 forming circles, 31 active and 2 disabled. The service answers:

```json
{ "scope": "regions",
  "totals": { "forming": { "count": 8 }, "active": { "count": 31 }, "disabled": { "fewerThan": 5 } } }
```

Why not `2`? In a small region, "1 suspended account" can point at a person somebody knows. The answer must not lie either, so it does not say `0`. It uses a different field.

From [totals.ts](../../../packages/member-auth/totals.ts):

```ts
export type Total = { count: number } | { fewerThan: number };
```

`|` is a TypeScript *union*: a `Total` is one shape or the other. Code must check which one it has before using it:

```ts
<dd>{'count' in total ? total.count : `Fewer than ${total.fewerThan}`}</dd>
```

`'count' in total` asks "does this object have a field named count?". After that check TypeScript knows which fields exist.

The rule itself is one line:

```ts
const hidden = !scope.global && count < SMALLEST_REGIONAL_COUNT;
```

A global admin gets exact numbers. A regional zero is also hidden, because "exactly 0" is information too. There is no overall sum in the answer: with a sum of 41, Ravi could subtract 8 and 31 and find the hidden 2. An admin with two regions gets one sum over both and cannot ask for one region alone.

## Who may count what

```ts
const grants = actor?.grants.filter(grant => grant.domain === domain) ?? [];
const global = grants.some(grant => grant.type === 'global');
const regions = grants.flatMap(grant => (grant.type === 'region' && grant.id ? [grant.id] : []));

return global || regions.length ? { global, regions } : undefined;
```

- `actor?.grants` gives `undefined` instead of an error when there is no admin. `?? []` then uses an empty list.
- `flatMap` runs the function on each grant and joins the small lists. An empty list adds nothing, so grants of other kinds disappear.
- `undefined` means "no access", and each service turns it into its own 403.

The regions come from the verified login, never from the address, so nobody can ask for a region that was not given to them. Identity and Calls use this function. Groups already had `readRegionsForGrant` for its list and uses it here too. Reports have no region, so only a global admin sees that card.

## What "today" means

From [totals.ts](../../../services/calls/src/totals.ts) in Calls:

```sql
count(*) FILTER (
  WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
)::int AS "startedToday",
count(*) FILTER (WHERE status='active' AND expires_at>now())::int AS "activeNow"
```

Read the time from the inside out:

1. `now() AT TIME ZONE 'UTC'` is the clock on a wall in UTC, for example `2026-12-27 10:15`.
2. `date_trunc('day', …)` cuts it to `2026-12-27 00:00`.
3. The second `AT TIME ZONE 'UTC'` turns that wall time back into an exact moment.

Without the two conversions, "today" would depend on the settings of the database server. In India the day on this card starts at 05:30 in the morning, so the card says "Today starts at 00:00 UTC".

`FILTER` counts only matching rows, so one pass over the table gives both numbers. `startedToday` includes calls nobody answered. `activeNow` needs an answered call. `expires_at>now()` leaves out a call that is over time but not yet closed by the [sweeper](../calls/05-sweeper-and-ending.md).

## Four cards that do not wait for each other

From [Dashboard.tsx](../../../apps/admin/features/dashboard/Dashboard.tsx):

```tsx
type CardState =
  | { step: 'loading' }
  | { step: 'failed'; message: string }
  | { step: 'ready'; data: Totals; loadedAt: Date };
```

A card is in exactly one state. When a refresh fails, the old numbers are gone, because `failed` has no `data` field. An admin who has lost permission does not keep looking at protected numbers.

```tsx
useEffect(() => {
  void load();
}, []);
```

React runs an *effect* after the card appears. The empty list `[]` means "only once each time the card is put on the page". `void` says that we do not wait for the result here; `load` handles its own errors.

Most admin pages stay in memory while hidden, so a half-written form is not lost. Then a hidden Dashboard would never load again: suspend somebody under Users, come back, and the old number would still be there. So [Workspace.tsx](../../../packages/browser/Workspace.tsx) removes this one page when you leave it:

```tsx
const unmounts = name === 'Dashboard' ||
  !retainGroups && ['Groups', 'Location', 'Albums', 'Family', 'Classes'].includes(name);

if (unmounts && active !== name) {
  return null;
}
```

Returning `null` shows nothing, and React forgets the cards and their numbers. Opening Dashboard again creates new cards, so the effect runs again and asks for fresh numbers.

If Calls is stopped, only its card says "This service is not available right now." and offers **Try again**. If the permission is missing, only that card says so. Waiting for all four with one `Promise.all` would lose three good answers because of one bad one.

`Cache-Control: no-store` on every answer, also on refusals, tells browsers and proxies not to keep a copy. "Loaded at 10:15:03" is the clock of the admin's own computer. The numbers load again on every visit, but not while you stay on the page; use **Refresh** for that.

## Limits

- Every service asks Identity whether the login is still valid. If Identity is stopped, all four cards fail.
- An admin login lasts five minutes. After that the site asks for sign-in again; a card cannot fix this.
- An account waiting for deletion or for a parent counts as active, as on the Users page.
- An organization permission for Calls does not open the totals.
- Counting reads the whole table each time. If that becomes slow, store daily numbers in each service.
- Hiding small numbers is not complete anonymity. Someone who compares a number over many days can still learn something.

## Check it

| Test | Needs |
| --- | --- |
| `tests/admin-dashboard-ui.test.ts`, `tests/workspace.test.ts` | nothing |
| `tests/admin-totals-identity-db.test.ts` | `IDENTITY_DB_TEST=1`, `IDENTITY_DATABASE_URL` |
| `tests/admin-totals-groups-db.test.ts` | `GROUPS_TEST_URL` |
| `tests/admin-totals-calls-db.test.ts` | `CALLS_TEST_URL` |
| `tests/admin-reports-db.test.ts` | `ADMIN_TEST_URL` |

The page test replaces React's state with a small stand-in and answers requests itself. Nobody has checked the page in a real browser yet.

**Exercise:** add "resolved" to the Reports card. Which three places change: the SQL, the contract, and what else?

**Interview question:** why does the answer have a `fewerThan` field instead of sending `4` or `0`?
