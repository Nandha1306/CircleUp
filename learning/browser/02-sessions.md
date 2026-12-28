# 02 · Browser sessions

[Previous · Navigation](01-navigation.md) | [Next · Run the tests](../../packages/browser/README.md#member-sessions)

Previously the shell displayed its pages immediately. Now the
[sign-in component](../../packages/browser/Shell.tsx) requests an email code.

~~~ts
await api('/auth/otp/request', 'POST', {email});
setStep('code');
~~~

The braces create an object with one field. Await waits for the server to
acknowledge the request. Only then does React display the code form. Identity
checks the digits and, for signup, the profile. Admin takes an extra step.
The ordinary member result stays behind the MFA form. The dedicated `/auth/admin/session` endpoint verifies the authenticator code and returns a short-lived elevated credential before admin pages mount. Refreshing an admin login returns to MFA.

The [transport](../../packages/browser/api.ts) remembers the current session
object when each request starts.

~~~ts
if (member && member === memberSession) member.dispose();
else if (!member && current && current === session) clearSession();
~~~

A 401 from an old request must not clear a newer login. The final comparison
checks object identity, so a session replaced by refresh survives a late
failure. Identity rotates the refresh credential in an HttpOnly cookie.
The API helper never reads it. Test an expired session with browser.test.ts
and check the live local cookie flow with identity-browser.mjs.

Next [Scoped policies](03-policies.md)

Connected member pages now bind the existing MemberSession before mounting Albums/Inbox. See the [integration walkthrough](../tasks/05-integration.md) for the actual effect, refresh ownership and late-response guard. Identity separately allowlists the exact optional admin HTTPS origin; this is browser transport permission, not an admin grant.

## Stop authenticated Location work before explicit logout

Before the 26 December fix, the member session was revoked first. Location then unmounted and could no longer authenticate its share-stop request, so a peer could see the last point until its expiry. The connected client now registers cleanup while its view is mounted:

```ts
useEffect(() => session.onBeforeLogout?.(stop), [session, stop]);
```

`?.` makes registration optional for older adapters and small test doubles. The returned function unregisters the callback when React removes or replaces that view. The concrete `MemberSession.logout()` records the current generation, user ID and session ID before awaiting cleanup. It checks that the same login still owns the session after cleanup and again after obtaining a credential. If another login replaced it, the old logout returns without sending DELETE or clearing the replacement. Its `finally` block also clears memory only while the original login still owns the session. `Promise.allSettled` waits for successful and failed cleanup attempts, so a failed Location request cannot trap someone in a signed-in state.

The identity check matters because `verify()` can finish while an asynchronous cleanup is pending. A replacement login must not be revoked by that older logout. A same-session refresh is allowed because it preserves both IDs. If replacement happens after the DELETE request has already started, the guard can prevent old logout cleanup from clearing new in-memory state, but it cannot cancel a server request already sent. The final focused review run passed 31 tests: 23 member-session cases and 8 waiting-session cases. A verified replacement advances the session generation and detaches any older refresh promise, preventing a delayed rotation from restoring the old login or poisoning the replacement's next refresh.

This is a shared client lifecycle change; it changes no Identity server endpoint, token format or RPC. See the [Location logout walkthrough](../services/location/13-arrival-alerts.md#stop-an-active-share-before-logout) for the source excerpts, input-to-output order, failure boundary and regression evidence. The PR description links the separately published dated browser acceptance record and its before/after live evidence.

The feature-facing type keeps that capability optional:

```ts
export type MemberSessionAccess = Pick<MemberSession, 'identity' | 'access'> &
  Partial<Pick<MemberSession, 'onBeforeLogout'>>;
```

`Pick` selects named properties from the full class. The `|` lists either property name, and `&` combines the selected property sets. `Partial` makes the selected logout-registration method optional. The actual member app has the method, while older adapters and focused test doubles remain compatible. This type describes what a feature can use; the concrete session class owns the logout sequence.

## Staying signed in through an outage

The refresh cookie always lasted 30 days, but two things ended the login much earlier.

**1. Any failed refresh signed you out.** `credential()` in
[session.ts](../../packages/member-ui/session.ts) called `dispose()` on every error, so a train
tunnel looked the same as "your login was revoked". Now it asks first:

```ts
function transient(error: unknown): boolean {
  const { status = 0, name } = error as { status?: number; name?: string };

  return status === 408 || status === 429 || status >= 500 || name === 'TypeError' || name === 'AbortError';
}
```

`const { status = 0, name } = ...` is destructuring: it pulls two properties into variables and
uses `0` when `status` is missing. `fetch` throws a `TypeError` when the network is down and an
`AbortError` when our 8-second timer cancels it. Those, and server trouble, keep the login. A real
answer such as 401 or 403 still signs out.

`restore()` (page reload) follows the same rule and retries after 1, 2, 5, then every 15 seconds,
or immediately when the browser says it is `online`.

**2. A lost reply looked like theft.** A refresh token works once. If the server swapped it but
the reply never arrived, the browser sent the old one again and the whole login was revoked.
[service.ts](../../services/identity/src/sessions/service.ts) now allows that within 30 seconds,
but only if the replacement was never used:

```ts
const retry =
  refresh.usedAt !== null &&
  now.getTime() - refresh.usedAt.getTime() <= RETRY_GRACE_MS &&
  !(await queries.rotatedSince(session.id, refresh.usedAt, refresh.digest));
```

On a retry the lost replacement is marked as used long ago. If somebody else does hold it and
tries it, the login is revoked, exactly as before.

**Cost of this rule:** a stolen token that was used in the last 30 seconds also gets this chance.
Logout, suspension, erasure and expiry are checked first and are unaffected.

Try it: `pnpm vitest run tests/member-session.test.ts`. Exercise: why must the retry be refused
once the replacement has been used?

**Retrying must not mix two people.** While `restore()` retries, the sign-in form is usable.
`verify()` therefore first cancels the retry and raises `generation`, so an old answer is
ignored, and takes the same browser lock as refresh so the old cookie cannot be written after
the new one.
