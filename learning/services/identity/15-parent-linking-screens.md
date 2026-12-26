# 15 — Parent-linking screens

[Previous: teens and parent approval](14-teens-and-parents.md) · [Course index](README.md) · [Next: teacher accounts](16-teacher-accounts.md)

CU-113 adds shared controls for teen and parent linking. The web and native screens pass their own `Line`, `Field` and `Button` components; this package owns the flow and calls Identity. The active-family screen can mount `ParentLinking` with `waiting={false}`. `MemberSignIn` mounts it with `waiting={true}` for a teen who must wait.

Source: [shared parent-link controls and client](../../../packages/member-ui/guardians.tsx), [member session](../../../packages/member-ui/session.ts), [shared sign-in](../../../packages/member-ui/SignIn.tsx), [native login controller](../../../apps/mobile/features/auth/controller.ts), and [browser acceptance tests](../../../tests/guardian-browser.test.ts).

The disposable browser fixture waits for its PostgreSQL clients to emit `end`
after draining the pool, then drops its database without `FORCE`. Pool removal
can finish before the underlying socket closes. Force-dropping during that gap
can terminate a closing client and fail CI with an unhandled shutdown error,
even when the browser assertions passed. Waiting for the owned connections
preserves real cleanup failures instead of suppressing them.

| Flow | Before | After |
|---|---|---|
| Teen verifies a signup code | No waiting screen explained the limited session | Waiting screen explains approval and offers parent requests |
| Parent receives a request | API existed without these shared controls | Parent can refresh, acknowledge consent, accept or decline |
| Parent approves | A fresh waiting credential did not automatically become an active session | Check approval rotates the current session before opening the app |
| Parent ends a link | Backend operation existed | A second confirmation warns about the child's access |
| Approved teen wants a second parent | The API allowed two parents, but the form was only on the waiting screen | The form also appears for an approved teen with one parent |

## Waiting credentials stay limited

`MemberSession.identity` means the session can use ordinary member APIs. A waiting sign-in instead fills `waitingIdentity`. The credentials stay in memory either way, but normal `access()` rejects the waiting state. Parent-link APIs use `guardianAccess()` and logout can still end the login. Rotation binds its cross-account check to whichever identity is current, including `waitingIdentity`, so an expired waiting login can rotate through Identity. Browser `restore()` skips both active and waiting logins; it only restores when there is no in-memory account. `refresh()` forces the regular Identity refresh endpoint after the overview reports `ACTIVE`; Identity checks parent approval again and can return an active credential without another email code.

```ts
private accept(result: { accessToken: string; refreshToken?: string; accountState?: 'ACTIVE' | 'WAITING_FOR_PARENT' }): string {
  if (result.accountState !== undefined && result.accountState !== 'ACTIVE' && result.accountState !== 'WAITING_FOR_PARENT') {
    throw new Error('Invalid login response');
  }
  const identity = readMemberIdentity(result.accessToken);
  this.identity = result.accountState === 'WAITING_FOR_PARENT' ? undefined : identity;
  this.waitingIdentity = result.accountState === 'WAITING_FOR_PARENT' ? identity : undefined;
  this.token = result.accessToken;
  this.refreshToken = result.refreshToken ?? this.refreshToken;
  this.options.changed();
  return result.accessToken;
}
```

The `accountState` field is the server's presentation signal; the app does not attempt to verify or reinterpret JWT audiences. The server still enforces that a waiting token only works for Identity's parent-link, logout and refresh operations. Old responses without `accountState` remain ordinary sessions for compatibility with existing fixtures.

In TypeScript, `private` restricts this method to the session class. The `?` after `accountState` means older responses may omit it; the `|` joins its two allowed string values. Network responses still need the runtime `if` check because TypeScript types disappear when JavaScript runs. The conditional expression `condition ? first : second` puts a waiting teen into `waitingIdentity` and clears normal `identity`. The `??` operator keeps the previous refresh credential only when the new response omits it. For example, `WAITING_FOR_PARENT` fills only the limited identity; a later `ACTIVE` refresh swaps it into normal identity before notifying the screen.

## Transport and stale accounts

`createGuardianApi` receives credentials from the owning login controller. Browser requests use cookies with `credentials: 'include'` and never attach `Authorization`. Native requests use `credentials: 'omit'` and attach a bearer token. Refresh credentials are never stored by this client or put into URLs. `current()` binds asynchronous requests to the session generation, and the API checks it after obtaining credentials and after the response. A 401 only clears the same still-current login; late responses cannot clear a replacement account.

```ts
const token = await options.access(signal);
if (options.current && !options.current()) throw new Error('Session changed');
const response = await fetch(options.origin.replace(/\/$/, '') + '/v1/auth/' + path, {
  method, signal: controller.signal, cache: 'no-store', redirect: 'error',
  credentials: options.platform === 'web' ? 'include' : 'omit',
  headers: {
    'X-CircleUp-Client': options.platform,
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.platform === 'mobile' ? { Authorization: `Bearer ${token}` } : {}),
  }, body: body ? JSON.stringify(body) : undefined,
});
```

`await` waits for the owner's credential before making the request. The spread syntax `...(condition ? object : {})` adds headers only when needed: native calls receive the bearer header, while web calls use their existing cookies. The final session-generation check rejects a response if logout or another login happened while the request was pending. The timeout belongs to the request's `AbortController`; its timer and external abort listener are removed in `finally`, whether the request succeeds or fails.

## Teen and parent screens

The waiting screen asks for a parent email and says plainly that no invitation email is sent. It shows pending requests and their expiry, and lets the teen cancel one. It can check again; when the server says `ACTIVE`, it forces refresh and the owner can render normal app access. An approved teen can also cancel a remaining pending request from the active parent-link view, but cannot remove an approved parent.

An approved teen with one parent can also add a second. Both places show the same `requestForm`, so the email field and its messages exist only once:

```tsx
{data?.guardians.length === 1 && (
  <>
    <Line text="Add a second parent. No email is sent; ask them to sign in with this address." />
    {requestForm}
  </>
)}
```

`data?.guardians` means "read `guardians` only if `data` has loaded". The count works because Identity lists parents only for people under 18: an adult has 0, and a teen with 2 has reached the limit. To change parents, add the new one first, wait for approval, then the old parent ends their link. The teen stays signed in because one parent is always approved.

The parent sees incoming requests and must first activate the consent acknowledgment, then press Accept. Acceptance sends exactly `consentVersion: 'v1'`; decline needs no consent. Ending an active child link requires a second button press after the warning that the child may be signed out. Expired and closed records are omitted by the API, so an empty list says “No open parent requests or links” instead of inventing a declined or expired history.

Both screens cover loading, empty, error and data states. Parents can refresh their list when a new request arrives. The client maps known server error codes to fixed text and never shows an internal response body. A synchronous operation lock prevents double taps before the busy state renders; the backend also makes repeat writes safe. Fetches have an eight-second timeout and support cancellation. Responses must contain valid link IDs, dates and child identity fields before the UI offers a consent prompt.

## Native login owner

The default native app uses `LoginController`, rather than `MemberSession`. Its
transport preserves `accountState`, and its waiting screen uses the same
`ParentLinking` controls. Normal `accessToken()` and background location access
reject waiting credentials. `guardianAccess()` is restricted to the Identity
client, and `checkParentApproval()` rotates before opening Groups. A numeric
session epoch invalidates old parent-link clients after logout or a replacement
login. Tokens stay private to the existing owner.

The active parent controls are in the web Family tab and below the normal native
community screen. The separate native realtime entry also mounts the same
controls. The latest `release` also contains Nandha's cookie-based session restoration
and member-name changes. CU-113 preserves them: a waiting teen can reload the page
and return to the waiting screen without gaining ordinary member access. The
parent-link client does not create another credential store.

## Integrating the release session changes

GitHub tests the combined PR and `release`. The original branch passed on its
older base, but the automatic merge combined a new cross-account refresh guard
with CU-113's waiting identity. Reading `this.identity.userId` then failed for a
waiting teen. The guard now uses the same identity that owns the current credential:

```ts
const currentIdentity = this.identity ?? this.waitingIdentity;
// The fresh-credential return is above this block in credential().
if (!this.refreshing) {
  const epoch = this.generation;
  const userId = currentIdentity?.userId;
  if (!userId) throw Object.assign(new Error('Sign in first'), { status: 401 });
```

Here `?.` reads the user ID only when an identity exists. The existing subsequent
refresh-response check still rejects a different account and clears the current
login. The browser lock around cookie rotation also stays in place. `restore()`
returns early for either an active or waiting identity already in memory.

The browser regression test now reloads a waiting teen's page and verifies one
restoration refresh, followed by no extra refresh for request/cancel/list actions.
The A05 integration test calls `guardianAccess()` for Identity while waiting,
checks that ordinary access is denied, then explicitly calls `teen.refresh()`
after account approval before exercising the separate group-approval flow.

## Verification

`tests/member-waiting-session.test.ts` checks waiting identity separation, normal API denial, approval refresh promotion, denied refresh cleanup and unknown-state rejection. `tests/guardian-ui.test.ts` checks browser cookie transport, native bearer transport, response validation, timeout cancellation and stale-session handling. `tests/mobile-parent-linking.test.ts` verifies that the native controller blocks ordinary feature access while waiting and opens Groups only after approval and refresh.

The focused command below includes the existing session and native authentication regression tests and two real browser scenarios. The waiting-session suite also covers expired waiting credential rotation, cross-account rejection and confirms browser restore does not replace an existing waiting login:

```powershell
pnpm exec vitest run tests/guardian-browser.test.ts tests/guardian-ui.test.ts tests/member-waiting-session.test.ts tests/member-session.test.ts tests/mobile-parent-linking.test.ts tests/mobile-auth.test.ts --maxWorkers=1
```

The browser tests require `CU113_BROWSER_TEST=1` and `CU113_TEST_URL` pointing to `/postgres` on a dedicated loopback PostgreSQL instance. They create `circleup_identity` and remove only the database they created; an existing database causes setup to fail. They use the actual Identity routes, migrations, session tokens and browser cookies over fixture HTTPS. A synthetic in-memory mailbox supplies signup codes. They cover waiting signup, request/cancel, explicit consent, approval refresh, withdrawal, returning to sign-in, decline, expiry and retry. The test-only `QT` region allows ages 13 and above; the application's global minimum age of 18 is unchanged.

The `teen-parent-ui` CI job runs these tests with isolated PostgreSQL and Chromium and uploads `.tmp/cu113-parent-links.png`. Workflow syntax was checked with actionlint. Hosted CI, deployed gateway acceptance, actual email delivery and a physical phone still need verification after publication; local browser evidence does not establish those results.

After integrating `release` commit `6386012` on 24 December 2026, the full local test run passed **477 tests**, with **154 skipped** infrastructure-dependent tests. The real CU-113 browser scenarios ran, including reload of a waiting session. The separately enabled A05/A06 provider run passed **10 tests** with actual PostgreSQL, Valkey, feature providers and browser recovery, including the corrected teen account/group approval flow and withdrawal. The waiting-session suite passed **8 tests**, including cross-account rejection. The existing connected-page logout regression test waits for the mock request to start before disposing its login, rather than assuming a fixed number of promise turns; its assertion still verifies that the late private response is rejected.

The complete `pnpm check` passed lint, web/native type checks, contract validation,
the test run above and production builds. The LiveKit chunk-size warning remains
non-failing. Hosted CI must run again on the pushed integration fix before merge.

## Practice

1. Trace why `guardianAccess()` can refresh a waiting login while `access()` cannot return it to Groups.
2. What prevents a late 401 from signing out a different account?

Interview question: Why does parent approval trigger session refresh instead of asking the teen to repeat OTP verification?

Next — [User access and suspension](16-admin-users.md)
