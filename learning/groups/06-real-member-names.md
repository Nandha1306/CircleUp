# 06 · Real member names

Previous: [The parent dashboard](05-parent-dashboard.md) · [Index](README.md)

## Before and after

| Before | Now |
| --- | --- |
| Screens showed "Member · a241815f", "User e" or "Member 2" | Screens show "Pavi" |
| Groups sent the user id as `displayName` | Groups asks Identity for the name |
| Each screen invented its own label | All screens use one helper, `memberName` |

## Why Groups has to ask

Each service owns its data. Names live in Identity's database (`identity.accounts.display_name`). Groups only knows user ids. Groups must not read another service's database, so it asks over **gRPC**: a way for one program to call a function in another. We could also copy names into Groups, but then every rename must be copied too.

```text
screen -> Groups: GET /v1/groups/<id>/members
Groups -> its database: who is in this circle, and are you one of them?
Groups -> Identity: ListDisplayNames([id1, id2])
Identity -> Groups: [{ id1, "Nandha" }, { id2, "Pavi" }]
Groups -> screen: members with displayName
```

## The contract

From [internal.proto](../../docs%20v2/internal.proto):

```proto
service ProfileService {
  rpc ListDisplayNames(ListDisplayNamesRequest) returns (DisplayNames);
}
```

`rpc` declares one callable function, its input and its output. `repeated string user_ids` in the request means "a list of strings". In TypeScript the field is called `userIds`.

## Identity: give only what is needed

From [profile-repository.ts](../../services/identity/src/profile-repository.ts):

```ts
'SELECT id, display_name AS "displayName" FROM identity.accounts WHERE id = ANY($1::uuid[])',
```

- `$1` is a placeholder. The id list travels separately from the SQL, so it can never be run as SQL.
- `ANY($1::uuid[])` means "id equals any item of this list".
- Only two columns are selected. Email, birth date and region never leave Identity.

From [server.ts](../../services/identity/src/eligibility/server.ts):

```ts
({ userIds = [] }) => userIds.length > 0 && userIds.length <= 200 && userIds.every(isId),
```

`{ userIds = [] }` takes the field out of the request and uses an empty list when it is missing. The same check, written longer:

```ts
const userIds = request.userIds ?? [];
return userIds.length > 0 && userIds.length <= 200 && userIds.every(isId);
```

The limit of 200 stops one call from asking for every account. Before this check, `guarded` confirms the caller's certificate is allowed; other callers get `PERMISSION_DENIED`.

## Groups: check membership first, then ask

From [actions.ts](../../services/groups/src/actions.ts):

```ts
if (!rows.length) fail(404);

// Names are looked up only after the membership check, with no transaction held.
const found = await names(rows.map(row => row.userId)).catch(() => []);
const displayNames = new Map(found.map(account => [account.id, account.displayName]));
```

- The order matters. A stranger gets 404 before Identity is asked anything.
- `.catch(() => [])` means "if the call fails, continue with an empty list".
- A `Map` is a lookup table: `displayNames.get(id)` returns the name, or `undefined`.

Business rule: the member list is more important than the names. If Identity is down, the list still loads with the id as `displayName`, and a warning is logged without ids or names.

[eligibility.ts](../../services/groups/src/eligibility.ts) sends at most 200 ids per call and gives each call 1.2 seconds. In the local demo without Identity it answers `User 1`, `User 2` and so on.

## Screens: one naming rule

From [names.ts](../../packages/member-ui/names.ts):

```ts
const shared = readable(name) === 'you' ||
  members.some(other => other.userId !== userId && readable(other.displayName) === readable(name));
return shared ? `${name} (${userId.slice(0, 4)})` : name;
```

`readable` ignores letter case and outer spaces, so "pavi" and "Pavi " count as the same name. A person who names themselves "You" also gets a short id, because screens use "You" for the reader. `some` answers "does at least one item match?". `slice(0, 4)` takes the first four characters.

| Member list says | Screen shows |
| --- | --- |
| `Pavi`, only one | Pavi |
| two people called `Pavi` | Pavi (a241) and Pavi (b777) |
| name equals the id, owner | Circle owner |
| name equals the id, second in the list | Member 2 |
| a person called `You` | You (a241) |
| id not in the list | Member; in expenses, Past member (a241) |

Two people with the same name matter most in **Pay** buttons: money must not go to the wrong one.

Calls, Expenses, the circle's member list and the map markers all use this rule. Expenses and the member list say "You" for yourself. React writes names as plain text, so a name such as `<b>x</b>` is shown as typed and never run as HTML.

## A bug we fixed: invitation preview

**Preview invitation** failed in [Groups.tsx](../../packages/groups-ui/Groups.tsx). Every `GET` used the cached reader, and that reader does not send the `Invite-Token` header.

```ts
// The cached reader sends no invitation token, so previews use a plain request.
if (method === 'GET' && !invite) {
```

`!invite` means "there is no token". Only those requests use the cache now. The lesson: when you add a shortcut path, check that it sends everything the normal path sends.

## Tests

- [member-names.test.ts](../../tests/member-names.test.ts): the naming rule.
- [group-member-names.test.ts](../../tests/group-member-names.test.ts): names shown, Identity down, stranger.
- [identity-eligibility-rpc.test.ts](../../tests/identity-eligibility-rpc.test.ts): allowed and refused callers, bad requests.
- [groups-web.test.ts](../../tests/groups-web.test.ts): a real browser presses Preview invitation. It needs Chrome:

```bash
GROUPS_WEB_TEST=1 pnpm exec vitest run tests/groups-web.test.ts
```

In PowerShell, set `$env:GROUPS_WEB_TEST = '1'` first. Expected: 2 tests pass.

Troubleshooting: if you see "Member 2" instead of names, Groups could not reach Identity. Look for "Member display names unavailable" in the Groups log. Restart the services after changing the proto file.

## Limits

- Names are fetched on every member list request. There is no cache.
- A rename appears after the next refresh, not instantly.
- A person who left the circle is shown as "Past member (a241)" in old expenses, because the member list no longer has their name.
- Names are chosen by users. Someone can copy another person's name; the short id only shows that two people differ, not who is genuine.
- Any service allowed to check accounts may ask for names, not only Groups.

## How to extend

To show a profile picture, add a field to `DisplayNames.Account` with a new number, select the column in Identity, and pass it through the members route. Give only what the screen needs.

## Exercises

1. Show six id characters for duplicates. Which file and which test change?
2. In the members route, what would a stranger learn if Identity were asked before the 404?

Interview questions:

- Why does the list still load when Identity fails, while joining a circle is refused?
- Why is there a limit on the number of ids in one request?
