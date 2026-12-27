# 04 · Delete my account

Previous: [03 · Download my data](03-download-my-data.md) · [Index](README.md)

A member can delete their own account. It is the second part of APP-US-008. This is the only feature that permanently removes a person, so most of the design is about doing it safely.

## Before and after

| Before | Now |
| --- | --- |
| An account could only be suspended by an admin | A member can delete their own account |
| Personal rows stayed in eight databases forever | Every service erases its own rows and reports back |
| Nothing tied the services together for this | Identity keeps one record per deletion and one receipt per service |

## The four states

```mermaid
stateDiagram-v2
  [*] --> SCHEDULED: email code confirmed
  SCHEDULED --> CANCELLED: Keep my account
  SCHEDULED --> ERASING: 7 days have passed
  ERASING --> DONE: all seven services confirmed
```

The wait exists because deletion cannot be undone. A stolen phone or a bad day should not be enough. During the wait the member can sign in and press **Keep my account**. From `ERASING` on, sign-in is refused and cancelling is too late.

## One example from start to end

Ana shares a circle with Ben and Cam. Ana owns it.

1. Ana presses **Delete my account**. The app asks Groups which circles Ana owns and stops: hand over the circle first. Ana gives it to Ben and tries again.
2. Ana requests a code and types the six digits. `POST /v1/auth/deletion` checks the code, saves `SCHEDULED`, and revokes every login Ana has.
3. For seven days nothing is erased.
4. On day seven, Groups asks Identity for work, removes Ana's memberships and confirms.
5. Then Location, Media, Notifications, Expenses, Calls and Events each ask, erase and confirm.
6. The seventh confirmation deletes the account row. Ana's email can now register again, as a new account with a new id.

## How a service finds its work

Each service asks Identity once a minute. The shared loop is in [erasure.ts](../../packages/member-auth/erasure.ts):

```ts
for (const member of due) {
  try {
    await erase(member);
    await client.confirm(service, member.userId);
  } catch {
    // The error is not logged: database messages can carry ids or emails.
    warn('Account erasure failed; will retry');
  }
}
```

`await` runs the lines in order, so a service confirms only after its rows are really gone. If `erase` throws, `confirm` is skipped, and the same account appears again a minute later. That is why every `eraseMember` must be safe to run twice.

**Why ask, instead of sending an event?** A lost or expired event would leave personal data behind without anyone noticing. A missing receipt keeps the account in `ERASING`, which is easy to see and repairs itself.

## Why Groups goes first

From [deletions.ts](../../services/identity/src/deletions.ts):

```sql
AND ($1 = 'groups' OR EXISTS (
  SELECT 1 FROM identity.account_erasure_receipts g
  WHERE g.deletion_id = d.id AND g.service = 'groups'
))
```

`EXISTS` is true when the inner query finds at least one row. The other services see Ana only after Groups has confirmed. Otherwise a circle announcement could arrive after Notifications had finished, while Ana was still a member, and leave a new row about her.

## Why the account is erased last

Groups needs the email to remove invitations sent to it, and all services need the id. The account row holds both. The last receipt and the delete happen in one transaction with the account row locked, so two services confirming at the same moment still finish it exactly once.

## What is erased and what stays

| Erased | Stays, with only an id |
| --- | --- |
| Name, email, birth date, logins, parent links and consents, teacher mark | The deletion record itself |
| Memberships, join requests, email invitations | Admin moderation and policy history |
| Shares, points, pins, arrival alerts | |
| Uploaded photos and captions | |
| Inbox, preferences, devices | |
| Event replies, poll votes, who cancelled an event | Events and polls they created; a cancelled event stays cancelled |
| Call joins and declines | Call history |
| | Shared expenses and repayments |

Expenses stay because they also belong to the other people. Removing Ana's share would change what Ben owes.

[eraseMember in Expenses](../../services/expenses/src/erasure.ts) therefore does nothing on purpose. It exists so that Expenses still confirms.

## Circles the member still owns

The app checks this before asking for a code, but the member can create a circle during the wait. [Groups](../../services/groups/src/erasure.ts) then gives it to the active member who joined first. If nobody else is in it, it is disabled.

## Limits

- Backups and files somebody already downloaded are not touched.
- A kept expense or event shows the ordinary "Member" label.
- One unreachable service delays the end. It is retried every minute.
- Deleting a parent's account ends the parent link, so a teen with no other parent goes back to waiting.
- A member who was suspended during the wait is still erased, and can then register again.

## Tests

[account-deletion-db.test.ts](../../tests/account-deletion-db.test.ts) runs with `ERASURE_TEST_URL` pointing at a disposable PostgreSQL server. It compares every row of every table before and after: each changed row must be about the deleted person, and a second run must change nothing. [account-erasure.test.ts](../../tests/account-erasure.test.ts) covers the loop and the screen.

## Practice

**Exercise:** a new table `location_favourites(user_id, …)` is added. Which file must change, and which test would fail to notice if you forgot? How could that test notice by itself?

**Interview questions:**
1. Why does a service confirm after erasing, and not before?
2. What goes wrong if the Identity account is deleted first?
