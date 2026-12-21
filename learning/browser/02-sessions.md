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
A member result without a live challenge cannot unlock admin pages.

The [transport](../../packages/browser/api.ts) remembers the current session
object when each request starts.

~~~ts
if (response.status === 401 && current && current === session) clearSession();
~~~

A 401 from an old request must not clear a newer login. The final comparison
checks object identity, so a session replaced by refresh survives a late
failure. Identity rotates the refresh credential in an HttpOnly cookie.
The API helper never reads it. Test an expired session with browser.test.ts
and check the live local cookie flow with identity-browser.mjs.

Next [Scoped policies](03-policies.md)
