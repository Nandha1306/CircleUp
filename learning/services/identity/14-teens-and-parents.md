# 14 — Teen accounts and parent approval

[Previous: scoped policy](13-scoped-policy.md) · [Course index](README.md)

Tasks: CU-042 (a teen waits for a parent), CU-072 (parent links, consent records and the relationship check), and CU-113 (teen and parent approval screens).

## What changed

| | Before | Now |
| --- | --- | --- |
| Person under 18 signs up (when the age policy allows it) | Got a normal login | Gets a **waiting** login |
| Waiting login used in Groups, Calls, Media and others | Not applicable | Refused by every service |
| Parent | Did not exist | Signs in with the invited email, then accepts or declines |
| Teen and parent screens | API only | Teen can ask/check/cancel; parent can accept, decline or remove a link |
| Proof of the decision | None | One consent row per decision, which cannot be edited |

The registration age policy still starts at **18**. So teens cannot register until an administrator sets `registrationAgeMin` to a lower number, for example 13, in the Identity policy screen. Joining a circle has its own minimum age, also 18 by default: see [teen joining age](../../groups/03-teen-joining-age.md). This is on purpose: letting children in is a decision for the product owner, not a side effect of new code.

## The story with real values

1. Mia is 15. She signs in with a code. The reply contains `"accountState": "WAITING_FOR_PARENT"`.
2. She sends `POST /v1/auth/guardian-links` with `{"email":"dad@example.org"}`. A `PENDING` row is saved for seven days.
3. Her father signs in as `dad@example.org`. The sign-in code proves he owns that email.
4. He reads `GET /v1/auth/guardianship` and sees Mia under `requests`.
5. He sends `POST /v1/auth/guardian-links/{linkId}/decision` with `{"decision":"accept","consentVersion":"v1"}`.
6. Mia presses **Check again**. The app reads guardianship first. If it is active, it refreshes the session and replaces the waiting token with a normal login.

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

## What the screens do

`MemberSession.waiting` is set from the sign-in response. While it is true, `MemberSignIn` renders `WaitingForParent` instead of calling the app's `children(session)` function. The waiting screen explains that the parent must sign in with the exact email and that no email is sent. It lists pending requests and their expiry dates, and offers cancellation.

The screen flow changed in CU-113:

| Before | Now |
| --- | --- |
| Every successful sign-in tried to open the workspace | A waiting sign-in opens the parent request form |
| Approval APIs had no member screen | Teens ask/cancel/check; adults accept/decline/remove |
| Family kept its original data after a decision | A successful parent action reloads Family |

In [session.ts](../../../packages/member-ui/session.ts), accepting a login includes:

```ts
this.waiting = result.accountState === 'WAITING_FOR_PARENT';
this.options.changed();
```

`===` compares the value exactly and produces `true` or `false`. The server omits `accountState` for a normal login, so that comparison produces `false` after approval. Set it before `changed()` because that callback asks React to draw the screen again. Sign-out also resets it to `false`.

[SignIn.tsx](../../../packages/member-ui/SignIn.tsx) uses that value:

```tsx
{session.waiting
  ? <WaitingForParent {...{ session, Line, Field, Button }} />
  : children(session)}
```

`condition ? first : second` chooses one result. The `{...{ session, Line, Field, Button }}` syntax passes four named properties; it is equivalent to writing `session={session}`, `Line={Line}`, `Field={Field}` and `Button={Button}` separately. `children` here is a function, so the waiting branch never calls the function that opens the workspace or mounts its API clients.

The check button reads status before refreshing:

```ts
const { accountState } = await this.guardianship();
if (accountState !== 'ACTIVE') return false;
await this.renew();
return true;
```

`await` waits for an asynchronous operation to finish before continuing. For Mia, the first request can return `WAITING_FOR_PARENT`; the function returns `false` immediately. After Pavi accepts, the same request returns `ACTIVE`. Only then does `renew()` replace Mia's old waiting token with a normal token.

This order matters because a failed refresh disposes the session. With a still-valid token, checking a pending approval does not spend a refresh credential. Normal expiry handling can still renew an expired token before the status request. `renew()` shares the same in-flight refresh promise as normal API access, so simultaneous calls do not reuse a refresh credential twice. `MemberSession` checks its session generation before and after each approval request; a late response from a signed-out account is discarded. A generation is a counter increased when a login ends.

The [mobile bridge](../../../apps/mobile/features/shell/member-session.ts) asks the existing `LoginController` for the current access token and sends it in the `Authorization` header. It checks the account and login IDs before sending and after reading the reply. Native sign-in belongs to that controller, so the shared `MemberSignIn` waiting gate applies to web; native teen signup gating needs a separate controller integration when native teen registration is enabled. This change adds the parent screen to native without replacing its login owner.

On the parent screen, pending requests show the teen's name, email and consent statement. Accept sends `consentVersion: 'v1'`; decline records no acceptance. Removing an active link requires a second tap and refreshes the Family view afterward. If no other parent is linked, the teen becomes waiting and is signed out on the next refresh/check.

The request body in [session.ts](../../../packages/member-ui/session.ts) is:

```ts
decision,
...(decision === 'accept' ? { consentVersion: 'v1' } : {}),
```

`decision,` is shorthand for `decision: decision`. Object spread (`...`) copies the chosen object's fields into the body. Accept therefore sends `{"decision":"accept","consentVersion":"v1"}`; decline sends only `{"decision":"decline"}`. The version identifies the consent statement displayed by [GuardianRequests.tsx](../../../packages/member-ui/GuardianRequests.tsx). Change the text and version together when the consent policy changes.

The web and mobile hosts increment `familyVersion` after a successful action and pass `key={familyVersion}` to Family. A React `key` identifies a component instance. Changing it discards the old instance and mounts a new one, which loads the updated family data. The confirmation screen does not call `endLink()` until the adult presses **Confirm remove link**.

HTTP errors are shown as plain guidance: 400 asks for the parent's email, 403 explains the adult requirement, 404 says the request was not found, 409 explains a closed/full request, and 429 asks the user to try tomorrow. Mobile uses its existing controller to obtain a current access token for these Identity calls; it does not create another refresh-token owner.

## Current limits

- **Email to the parent.** No message is sent; the teen must tell the parent to sign in. This should change when a real email provider is connected.
- **Proof of parenthood.** We prove the adult owns the email and gave an adult birth date. We do not prove they are the real parent. A real launch needs a legal review and stronger checks.
- **Email spelling.** The part before `@` must match exactly, because accounts already work that way. `Dad@…` and `dad@…` are different.
- **Dates are UTC**, the same as registration.
- **Older under-18 accounts.** If a scoped policy already allowed them, they become waiting at their next refresh.

## Try it

The web screen tests use a local Vite fixture and Playwright. Run them with `MEMBER_APPROVAL_WEB_TEST=1 pnpm exec vitest run tests/member-approval-screens.test.ts` (PowerShell: `$env:MEMBER_APPROVAL_WEB_TEST='1'; corepack pnpm exec vitest run tests/member-approval-screens.test.ts`). They cover the waiting gate, parent accept/decline, confirmed unlink, Family reload and 400/403/404/409/429 guidance. Session and mobile bridge checks run with `pnpm exec vitest run tests/member-session.test.ts tests/mobile-member-bridge.test.ts`; they cover waiting, approval refresh, sign-out clearing, consent transport and account replacement.

Verified for CU-113: 20 session/mobile bridge tests and 7 opt-in browser screen tests passed. Browser replies are fixtures, not proof of a live Identity integration. The live two-browser walkthrough remains unverified: `pnpm local:up` could not start because port 5173 was already occupied, and the browser access host was unavailable.

The full `pnpm check` passed lint, TypeScript and contracts, then stopped with two failures among 620 tests (418 passed, 200 skipped). The existing `browser-render` import timed out and the `expense-events` subprocess returned no error text under the full parallel run. Rerunning those two files with `--maxWorkers=1` passed all 8 enabled tests; 6 database tests remained skipped. A separate `pnpm build` passed server compilation and both web/admin production builds. This focused retry does not mean the original full check passed.

For the live walkthrough, start `pnpm local:up`, set Identity's `registrationAgeMin` and Groups' `joinAgeMin` to 13 through the administrator screens, then register a 15-year-old in one browser. Ask `pavi.demo@example.test`; sign in as Pavi in a separate browser and accept under Family. **Check again** should open the teen's workspace. Remove the final link as Pavi and verify that the teen's next authenticated request is refused. If the port is occupied, identify the existing local app before starting another copy. The local admin dashboard may not expose Identity policy editing yet; do not treat fixture tests as verification of that configuration step.

Start a separate test database, then run:

```sh
IDENTITY_DB_TEST=1 IDENTITY_DATABASE_URL=postgres://… pnpm exec vitest run tests/identity-guardians-db.test.ts
```

Expected: guardianship database tests pass. Without the flag they are skipped. If you see `relation "identity.guardian_links" does not exist`, run `pnpm identity:migrate`.

## Practice

1. Change the request lifetime to three days. Which test must change?
2. A teen has two parents and one withdraws. What happens to the teen's login, and which line decides it?

Interview questions:

- Why is a different token audience safer than a check inside each service?
- Why does a stranger get 404 instead of 403?
- What goes wrong without the `FOR SHARE` lock?
