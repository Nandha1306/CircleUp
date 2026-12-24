# 05. Mobile onboarding recovery

[Previous: Android host and Back navigation](04-android-host-navigation.md) | [Next: location lifecycle](06-location-lifecycle.md) | [Learning index](README.md) | [Mobile setup](../../apps/mobile/README.md)

## Before and after

| Situation | Before | After |
|---|---|---|
| Correct code with no registration profile | Generic error on the code screen | Collect profile and fresh consent, then retry the same challenge |
| Birth date rejected by Identity | Generic error | Return to profile editing with a fixed explanation |
| Invalid code | Retry on the code screen | Keep the profile and offer the existing resend flow |
| Parent approval or group access | Form values could remain in the shell | Clear code and signup fields |

## Follow the request

[API adapter](../../apps/mobile/features/auth/api.ts) reads the HTTP status and
code. It supplies fixed messages and never displays the server's diagnostic text.
The property check prevents inherited object names from being treated as known
codes.

```ts
const message = (Object.hasOwn(known, code) ? known[code] : undefined) ?? (status === 401 ? 'Your code or session has expired. Please sign in again.'
```

This is the beginning of the fallback expression. The remaining status checks
provide generic messages for unknown errors. A request for a code does not
check whether an account exists. Identity can ask for a profile after verifying
the code. Its transaction leaves the challenge unconsumed if registration fails.

[LoginController](../../apps/mobile/features/auth/controller.ts) keeps the
verified code in a private field during recovery. The screen state carries a
boolean so the shell can display the registration form.

```ts
this.recoveryCode = code;
this.patch({ screen: 'email', signupRequired: true, error: this.message(error) });
```

A patch copies the previous state and replaces the listed fields. After the user
checks consent and submits, `completeRegistration` validates the profile and
calls verification with that code. An expired challenge returns to code entry
and can be resent. Editing the email or signing out discards the recovery code.
Ordinary invalid-code retries retain the profile. The resend timer uses the
60-second development default; Identity still enforces its configured cooldown.

```ts
const code = this.recoveryCode;
this.recoveryCode = undefined;
// Identity leaves the verified challenge unconsumed when registration fails.
this.patch({ screen: 'code', signupRequired: false, error: undefined });
await this.verify(code);
```

This excerpt follows profile validation in `completeRegistration`. The temporary
local variable holds the challenge for this attempt; clearing the private field
prevents another submission from reusing it concurrently. `await` waits for the
existing verification flow, including its busy flag and session-generation
checks. A further profile error restores recovery state; an invalid or expired
challenge stays on code entry. The code never goes into observable screen state,
device storage or logs. The recovery email is read-only until the user explicitly
chooses a different email, so a code cannot silently be submitted for another
address.

[LoginShell](../../apps/mobile/features/auth/LoginShell.tsx) shows the
[date-of-birth](../../apps/mobile/features/auth/LoginShell.tsx) notice and resets
consent during recovery. The client checks calendar validity, the 254-character
email limit and required profile fields. Identity decides eligibility using
the current regional policy. Birth dates are locked after registration.

## Limits and verification

The registration contract contains display name, birth date, region and consent
version. It has no student or teacher type. Adding those choices requires an
agreed backend contract and authorization rules before the UI can offer them.

Run `pnpm exec vitest run tests/mobile-onboarding.test.ts tests/mobile-auth.test.ts`
from the repository root. These tests use a simulated HTTP transport and the real
mobile adapter/controller. They do not establish native device or deployed
Identity acceptance. Check consent reset, keyboard input and the waiting screen
on a development device before release.

Verified locally on 24 December 2026: frozen dependency installation, 31 focused
onboarding/auth tests, and `pnpm check` passed (449 tests passed, 195 skipped;
lint, web/native types, contracts and production builds passed). Android export
also passed with a 1.9 MB Hermes bundle, using the non-live gateway example
`https://gateway.example.invalid/v1`. The skipped suites need their opt-in
infrastructure. These results establish neither actual email delivery nor
installation or acceptance on a phone. CU-112 remains partially implemented
because user-type requirements and physical-device acceptance are still open.
