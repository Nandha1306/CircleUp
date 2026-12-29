# Circle link, renaming and deleting

[Index](README.md) · Previous: [Admin groups](03-admin-groups.md)

## Before and after

| Before | After |
|---|---|
| A new invitation link for every person | One circle link for everyone, plus the personal invitations as before |
| Three people needed to use a circle | Two |
| Every circle saved as India | The owner's registration region |
| No rename or delete | Owner can do both |

## One link for everyone

Code: [join-links.ts](../../../services/groups/src/join-links.ts),
[013_join_links.sql](../../../services/groups/migrations/013_join_links.sql).

The server makes 32 random bytes, returns them once as `/join#g_<token>`, and stores only
a SHA-256 hash (a one-way fingerprint). A stolen database therefore holds no usable link.
The `g_` mark tells the screen to use the circle link routes; the token itself travels in
the `Invite-Token` header, never in an address.

The database allows one active link per circle:

```sql
CREATE UNIQUE INDEX group_join_links_active ON group_join_links(group_id) WHERE revoked_at IS NULL;
```

A `WHERE` on an index applies the rule only to matching rows, so old, turned-off links can
stay as history.

Because one link can be forwarded to anybody, it has limits a personal invitation does not:

- The owner approves each person by default. `checkJoin` runs when asking **and again when
  approving**, because age rules or seats may have changed in between.
- A removed member gets 403. Only a new personal invitation brings them back.
- It ends after 7 days, can be replaced or turned off, and holds at most 100 waiting people.
- School classes cannot use it.

A teen still needs a parent after the owner approves (`admit` calls `askParent`).

The join reply includes the circle id, including when a member retries:

```ts
return { status: needsParent ? 'waiting_for_parent' : 'joined', groupId: group.id };
```

This is an object with two named fields. The conditional expression
`needsParent ? first : second` selects the first value when `needsParent` is true.
The web screen passes `groupId` to its refresh function so it opens the circle
that was joined. Waiting responses use HTTP 202; active membership uses HTTP 200.
Owner approval returns `waiting_for_owner` earlier in the transaction.

The HTTP routes and response shapes are also listed in
[openapi.json](../../../docs%20v2/openapi.json). Shared-link preview and join use
POST with the credential in `Invite-Token`. Personal invitation routes remain
available alongside them.

### Approval repeats the checks

`POST /join-link/join` only creates a pending request when owner approval is on.
When the owner later approves, `join-links.ts` locks the circle again and runs
`checkJoin` again before activating the person:

```ts
const already = (await membershipStatus(db, groupId, found.user_id)) === 'active';

if (wanted === 'approved' && !already) {
  const { needsParent } = await checkJoin(db, group, { id: found.user_id }, options);
  await admit(db, groupId, found.user_id, needsParent);
}
```

The request can sit for a while. During that time the person may have been
removed, the age policy may have changed, or the last seat may have been taken.
The second check sees the current status and policy while the transaction owns
the circle lock. `requireSeat` refuses a full circle with 409. If admission
fails, the transaction leaves the request pending so the owner can review the
current state.

The link also caps pending requests at 100 per circle. The test
[`group-join-links-db.test.ts`](../../../tests/group-join-links-db.test.ts)
exercises two people racing for the last seat, a school circle, a full request
queue and approval after membership or seat conditions change. These are
PostgreSQL integration checks and need `GROUPS_TEST_URL`; without it Vitest
skips the database case. With an isolated PostgreSQL URL configured, the
focused command is:

```sh
node node_modules/vitest/vitest.mjs run tests/group-join-links-db.test.ts
```

Verification for this change: the focused test passed against an isolated
schema (1 test). The phone link parser test also passed (9 tests), and the
mobile TypeScript check and targeted ESLint check passed. A physical phone link
handoff was not part of this verification.

## The owner cannot use up an invitation

Opening your own link and pressing Decline used to consume it. `answerInvite` now refuses
(409) anyone who is already an active member, before saving a decision.

## Region

Groups asks Identity (`GetAccountRegion`) before creating a circle. If Identity does not
answer, creation returns 503. Guessing would apply the wrong age and size rules.
**Deploy Identity before Groups.** Circles created earlier keep `IN`.

## Default minimum size

[014_min_size.sql](../../../services/groups/migrations/014_min_size.sql) changes
the untouched global default, using this condition:

```sql
WHERE scope='global' AND revision=1 AND settings->>'groupMin'='3' FOR UPDATE
```

`->>` reads one JSON field as text. All three comparisons must match: the rule
must be global, still on its first revision and still have minimum size 3.
An administrator's later revision or a regional rule stays unchanged. `FOR UPDATE`
locks the matching row until the migration commits. The migration sets the
minimum to 2, takes a new policy revision and records before/after values in
`group_scoped_history`, keeping the existing audit trail.

Two active members can therefore use a circle with the default policy. A circle
with just its owner is still forming; this migration does not add members.

## Rename and delete

`DELETE /v1/groups/:id` sets `is_disabled` and `closed_at`. Nothing is erased: `lock()`
already refuses disabled circles, the list hides closed ones, running calls end because
membership checks now answer "not a member", and an administrator can re-enable the circle.

## Try it

`GROUPS_TEST_URL=... pnpm vitest run tests/group-join-links-db.test.ts`

On this Windows checkout `pnpm` was not on PATH. The equivalent runner is
`node node_modules/vitest/vitest.mjs run tests/group-join-links-db.test.ts`,
with `GROUPS_TEST_URL` set to a development PostgreSQL connection. The test
creates a random schema, applies the migrations there, and drops that schema
afterward. Do not point tests at a production database.

Verified in this continuation: the circle-link integration test, the existing
Groups integration test and the roster integration test passed against isolated
PostgreSQL schemas. The mobile token, Groups region client and Identity region
RPC focused tests passed (18 tests). Lint, server/mobile TypeScript checks,
contract validation and both production builds passed. The full default suite
passed 896 tests and skipped 430 environment-dependent tests before the focused
database run. The web build has a bundle-size warning.

The missing shared helpers in `joining.ts` were restored from the committed
implementation. `transaction` keeps the membership change and its queued event
atomic; `lock` serializes operations on one circle; `joinPolicy`, `requireSeat`
and `addMember` retain the existing rule and membership flow. No replacement
architecture was introduced.

Two actual signed-in browser contexts (Pavi and Mohan) verified circle creation,
shared-link preview, join request, owner approval, rename and delete through the
local gateway. Native mobile interaction and ending a running call/location
share when its circle closes remain unverified. Automated
token tests do not render the mobile screen. Feature availability notifications
and expense changes belong to later plan steps and are not implemented here.

Exercise: make the link last one day. Which single line decides it?
