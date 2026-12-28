# 14 — Teen accounts and parent approval

[Previous: scoped policy](13-scoped-policy.md) · [Course index](README.md)

Tasks: CU-042 (a teen waits for a parent) and CU-072 (parent links, consent records and the relationship check).

## What changed

| | Before | Now |
| --- | --- | --- |
| Person under 18 signs up (when the age policy allows it) | Got a normal login | Gets a **waiting** login |
| Waiting login used in Groups, Calls, Media and others | Not applicable | Refused by every service |
| Parent | Did not exist | Signs in with the invited email, then accepts or declines |
| Proof of the decision | None | One consent row per decision, which cannot be edited |

The registration age policy still starts at **18**. So teens cannot register until an administrator sets `registrationAgeMin` to a lower number, for example 13, in the Identity policy screen. Joining a circle has its own minimum age, also 18 by default: see [teen joining age](../../groups/03-teen-joining-age.md). This is on purpose: letting children in is a decision for the product owner, not a side effect of new code.

## The story with real values

1. Mia is 15. She signs in with a code. The reply contains `"accountState": "WAITING_FOR_PARENT"`.
2. She sends `POST /v1/auth/guardian-links` with `{"email":"dad@example.org"}`. A `PENDING` row is saved for seven days.
3. Her father signs in as `dad@example.org`. The sign-in code proves he owns that email.
4. He reads `GET /v1/auth/guardianship` and sees Mia under `requests`.
5. He sends `POST /v1/auth/guardian-links/{linkId}/decision` with `{"decision":"accept","consentVersion":"v1"}`.
6. Mia's app calls session refresh. Now she gets a normal login.

If he later sends `DELETE /v1/auth/guardian-links/{linkId}`, Mia is signed out on every device.

## Who must wait?

From [rules.ts](../../../services/identity/src/guardians/rules.ts):

```ts
export function waitsForParent(facts: GuardianFacts, now: number): boolean {
  return !facts.hasGuardian && !isAdult(facts.dateOfBirth, now);
}
```

`!` means "not" and `&&` means "and". Read it as: *no approved parent, and not an adult*.

| hasGuardian | Age | Waits? |
| --- | --- | --- |
| false | 15 | yes |
| true | 15 | no |
| false | 18 | no |

We **calculate** this every time instead of saving a `waiting` column. A saved value would become wrong on the 18th birthday unless some job updated it. A calculated value is always right.

The parent list follows the same rule. In [service.ts](../../../services/identity/src/guardians/service.ts):

```ts
const mine = isAdult(account.dateOfBirth, now)
  ? []
  : open.filter(link => link.childId === accountId);
```

`condition ? a : b` picks `a` when the condition is true, otherwise `b`. So a person who is 17 today sees "Parent: Asha". On their 18th birthday (UTC date) the list is empty, and the parent stops seeing the child. The old row and the consent history stay in the database. A separate job then sends the member one inbox message: see [lesson 19](19-turning-18.md).

**Known limit:** a circle request that was still waiting for a parent on the birthday can no longer be approved. Send a new invite: an adult joins directly. The old request expires 7 days after it was made.

## How one change protects every service

A JWT (the signed login token) has an **audience**: the name of who should accept it. Every CircleUp service accepts only one exact audience. In [tokens.ts](../../../services/identity/src/sessions/tokens.ts), a waiting teen gets a different one:

```ts
.setProtectedHeader({ alg: 'ES256', typ: waiting ? 'waiting+jwt' : 'at+jwt', kid: this.configuration.keyId })
.setIssuer(this.configuration.issuer)
.setAudience(this.configuration.audience + (waiting ? ':waiting' : ''))
```

`condition ? a : b` means "if the condition is true use `a`, otherwise use `b`". So the audience is `circleup` for a normal login and `circleup:waiting` for a waiting one.

Why not add an `if (waiting)` check to each service? Someone could forget it in one service, or in a new one. With this design a service that knows nothing about teens already refuses the token. This is called **failing closed**: the mistake-proof answer is "no".

Identity itself has two methods in [sessions/service.ts](../../../services/identity/src/sessions/service.ts):

- `authenticate` accepts normal logins only. For a waiting teen it answers 403 `PARENT_APPROVAL_REQUIRED`, so the app knows which screen to show.
- `authenticateWaiting` accepts both. Only sign-out and the parent-link routes use it.

Each refresh checks the facts again:

```ts
const response = await this.response(session, next.token, await queries.guardianFacts(session.accountId));
```

That is why Mia does not have to sign in again after her father accepts.

## Saving the parent's answer

From `answer` in [guardians/service.ts](../../../services/identity/src/guardians/service.ts):

```ts
const { link, child } = await this.lockLink(queries, linkId);
const guardian = await queries.account(guardianId);
// The account email was proved by a sign-in code, so matching it proves who was invited.
if (!guardian || guardian.email !== link.guardianEmail) throw notFound();
if (!isAdult(guardian.dateOfBirth, now.getTime())) {
  throw new IdentityError(403, 'ADULT_REQUIRED', 'A parent must be 18 or older');
}

const wanted = decision === 'accept' ? 'ACTIVE' : 'DECLINED';
// A repeated tap or a retried request must not add a second consent record.
if (link.status === wanted) return;
```

The order matters:

1. **Lock** the teen's row, so two changes to the same family happen one after the other.
2. Check **who** is asking. A stranger gets 404, not 403, because 403 would confirm that the link exists.
3. Check the parent is an **adult**.
4. If the answer is already saved, stop. A double tap gives one consent row, not two.

After that, the new status and the consent row are saved in one transaction. A **transaction** means both are saved or neither is. We can never have an approved link without its proof.

## Consent records are evidence

[Migration 006](../../../services/identity/migrations/006_guardian_links.sql) has two tables. `guardian_links` holds the current status. `guardian_consents` holds history: `GRANTED`, `DECLINED` or `WITHDRAWN`, with the time, the parent and the version of the text they saw. A database trigger refuses updates:

```sql
CREATE TRIGGER guardian_consents_no_update BEFORE UPDATE ON identity.guardian_consents
  FOR EACH ROW EXECUTE FUNCTION identity.keep_guardian_consent();
```

A **trigger** is a function PostgreSQL runs by itself. Even a mistake in our TypeScript cannot rewrite a past decision.

## The hard case: two things at the same moment

The father withdraws at the exact moment Mia signs in on a new phone. Without care, this can happen:

1. Sign-in reads "parent approved".
2. Withdrawal is saved and all *existing* logins are revoked.
3. Sign-in saves a new, fully working login. Nobody revokes it.

So sign-in first locks Mia's account row, from [sessions/repository.ts](../../../services/identity/src/sessions/repository.ts):

```ts
await this.client.query('SELECT id FROM identity.accounts WHERE id=$1 FOR SHARE', [accountId]);
// A separate statement sees changes committed while the lock was waiting.
return this.guardianFacts(accountId);
```

Withdrawal locks the same row with `FOR UPDATE`. The two locks cannot be held together, so one side waits:

- Sign-in goes first: withdrawal waits, then finds and revokes the new login.
- Withdrawal goes first: sign-in waits, then reads "no parent" and gives a waiting login.

During development we removed `FOR SHARE` and ran the race test. It failed, which shows the test really protects this rule.

## Asking from another service

`GuardianshipService.CheckGuardian` in [internal.proto](../../../docs%20v2/internal.proto) answers one question: does this adult supervise this teen now? It uses the same private port (9101) and the same certificate allow-list as `CheckSession`. It returns only `active: true` or `false`, never a birth date. It becomes false when the parent withdraws or the teen turns 18.

No other service calls `CheckGuardian` yet. `ListChildren` returns the id and name of each teen an adult supervises. Groups uses it to let a parent [approve a circle](../../groups/04-parent-approves-a-join.md).

## Limits and errors

| Rule | Error code |
| --- | --- |
| Only people under 18 can ask | `PARENT_NOT_NEEDED` |
| Not your own email | `OWN_EMAIL` |
| At most 2 open links (two parents) | `LINK_LIMIT_REACHED` |
| At most 5 new requests in 24 hours | `TOO_MANY_REQUESTS` |
| A request is open for 7 days | `LINK_CLOSED` |
| A teen cannot end an approved link | `PARENT_ONLY` |

## What is not done yet

- **Screens.** The shared web and mobile screens are CU-113; see [parent-linking screens](15-parent-linking-screens.md) for the client flow.
- **Email to the parent.** No message is sent; the teen must tell the parent to sign in. This should change when a real email provider is connected.
- **Proof of parenthood.** We prove the adult owns the email and gave an adult birth date. We do not prove they are the real parent. A real launch needs a legal review and stronger checks.
- **Email spelling.** The part before `@` must match exactly, because accounts already work that way. `Dad@…` and `dad@…` are different.
- **Dates are UTC**, the same as registration.
- **Older under-18 accounts.** If a scoped policy already allowed them, they become waiting at their next refresh.

## Try it

Start a separate test database, then run:

```sh
IDENTITY_DB_TEST=1 IDENTITY_DATABASE_URL=postgres://… pnpm exec vitest run tests/identity-guardians-db.test.ts
```

Expected: 12 tests pass. Without the flag they are skipped. If you see `relation "identity.guardian_links" does not exist`, run `pnpm identity:migrate`.

## Practice

1. Change the request lifetime to three days. Which test must change?
2. A teen has two parents and one withdraws. What happens to the teen's login, and which line decides it?

Interview questions:

- Why is a different token audience safer than a check inside each service?
- Why does a stranger get 404 instead of 403?
- What goes wrong without the `FOR SHARE` lock?
