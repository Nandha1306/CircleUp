# 03 · Shared OTP rules, with the code

[Previous: Startup and HTTP](02-startup-and-http-flow.md) · [Course index](README.md) · [Next: Delivery](04-fake-mailbox-delivery.md)

**Study goal:** Explain generation, cooldown, attempts, expiry and consumption. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


Read [otp-rules.ts](../../../services/identity/src/otp-rules.ts) for OTP behavior and [otp.ts](../../../services/identity/src/otp.ts) for the small memory adapter. Previously memory and PostgreSQL each copied the algorithm. They now call one OtpRules implementation. The HTTP contract, settings and database schema did not change.

## Separate deciding from storing

```text
InMemoryEmailOtp → OtpRules → update a Map entry
RegistrationService → OtpRules → save changes through a PostgreSQL transaction
```

A rule decides whether a code may be issued/verified and prepares the changed record. An adapter decides where that record lives. Sharing rules avoids fixing expiry or attempt behavior twice. The memory example remains synchronous; durable operations still require a transaction.

## 1. Settings and record shape

```ts
export const DEVELOPMENT_OTP_SETTINGS: OtpSettings = Object.freeze({
  lifetimeMs: 5 * 60_000, maxAttempts: 5, resendCooldownMs: 60_000,
});

export interface OtpChallenge {
  id: string;
  digest: Buffer;
  expiresAt: number;
  resendAt: number;
  failedAttempts: number;
  consumed: boolean;
}
```

export lets other files import a declaration. An interface describes required fields; it does not create an object. Buffer holds digest bytes rather than plaintext digits. Timestamp numbers use epoch milliseconds. Five times 60000 is five minutes; underscores only improve readability. Object.freeze protects default fields at runtime. These remain development defaults, not approved production limits.

OtpIssueResult describes success with delivery digits or cooldown with retryAfterMs. OtpVerifyResult describes success or a denial reason. The | in their definitions means one of those shapes. A caller checks issued/verified before reading the fields belonging to that branch.

## 2. Constructor and dependencies

```ts
constructor(secret: Buffer, options: OtpOptions = {}) {
  if (secret.length < 32) throw new Error('OTP hashing secret must contain at least 32 bytes');
  this.secret = Buffer.from(secret);
  this.settings = { ...(options.settings ?? DEVELOPMENT_OTP_SETTINGS) };
  const { lifetimeMs, maxAttempts, resendCooldownMs } = this.settings;
  if (![lifetimeMs, maxAttempts, resendCooldownMs].every(Number.isSafeInteger) ||
      lifetimeMs <= 0 || maxAttempts <= 0 || resendCooldownMs < 0) {
    throw new Error('OTP settings require positive integer lifetime/attempts and non-negative integer cooldown');
  }
  this.now = options.now ?? Date.now;
  this.generateCode = options.generateCode ?? (() => randomInt(0, 1_000_000).toString().padStart(6, '0'));
}
```

new OtpRules(...) runs this setup. this means the current instance. Buffer.from copies the secret so changing the caller's original bytes cannot change the instance. ?? chooses a default only for null/undefined, and ... copies settings. Destructuring pulls named fields into local variables. every checks all settings; the other conditions reject invalid ranges. A configuration error throws rather than silently weakening checks.

now and generateCode are functions supplied as dependencies. Real operation uses Date.now and Node's cryptographic randomInt. Tests replace them with a controlled clock and known digits. randomInt's upper bound is exclusive, so results range from 0 through 999999. toString and padStart retain leading zeroes: 12345 becomes '012345'. No new dependency or custom cryptographic algorithm is introduced.

## 3. Trusted clock and protected code

```ts
timestamp(): number {
  const now = this.now();
  if (!Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(now + Math.max(this.settings.lifetimeMs, this.settings.resendCooldownMs))) {
    throw new Error('OTP clock must return a safe non-negative epoch-millisecond timestamp');
  }
  return now;
}

private digest(email: string, id: string, code: string): Buffer {
  return createHmac('sha256', this.secret).update(JSON.stringify([email, id, code])).digest();
}
```

timestamp calls the selected clock and validates expiry arithmetic. OTP duration compares instants, so local timezones are irrelevant. Registration age, which compares calendar dates, is separate.

digest uses Node's established HMAC-SHA256 implementation. JSON.stringify gives email, challenge ID and digits structured boundaries. update supplies input and digest returns bytes. Verification recomputes these bytes and compares them with the saved digest; it does not decrypt a stored code. Keep the secret private and stable for persistent challenges. No code, digest secret or message should be logged.

## 4. Prepare issuance after cooldown

```ts
const now = this.timestamp();
if (previous && now < previous.resendAt) {
  return { issued: false, reason: 'RESEND_COOLDOWN', retryAfterMs: previous.resendAt - now };
}
```

issue receives an email and optionally its previous challenge. If a previous record exists and cooldown has not ended, return immediately. At exactly resendAt, issuance is allowed. A blocked request does not change the old record.

```ts
let code: string | undefined;
for (let attempt = 0; attempt < 10; attempt++) {
  const candidate = this.generateCode();
  if (typeof candidate !== 'string' || !/^\d{6}$/.test(candidate)) {
    throw new Error('OTP generator must return exactly six digits');
  }
  if (!previous || !timingSafeEqual(previous.digest, this.digest(email, previous.id, candidate))) {
    code = candidate;
    break;
  }
}
if (code === undefined) throw new Error('OTP generator repeatedly returned the previous code');
```

let permits reassignment. undefined initially means no digits selected. The regex requires exactly six digits. The comparison with the previous digest prevents an identical replacement code. break exits after acceptable digits; the ten-try bound prevents a broken injected generator hanging forever. timingSafeEqual is Node's comparison primitive for equal-length digest buffers.

```ts
return { issued: true, code, expiresAt, challenge: {
  id, digest: this.digest(email, id, code), expiresAt,
  resendAt: now + this.settings.resendCooldownMs, failedAttempts: 0, consumed: false,
} };
```

This excerpt follows generation of a fresh randomUUID id and expiry. It returns both sensitive delivery data and a protected record for the adapter. No storage has happened yet. The adapter saves challenge and returns only code/expiresAt internally; the HTTP route still returns accepted:true. Do not send this prepared object to a client.

## 5. Apply verification rules

```ts
const now = this.timestamp();
if (!challenge) return { verified: false, reason: 'INVALID_CODE' };
if (challenge.consumed) return { verified: false, reason: 'CONSUMED' };
if (now >= challenge.expiresAt) return { verified: false, reason: 'EXPIRED' };
if (challenge.failedAttempts >= this.settings.maxAttempts) return { verified: false, reason: 'ATTEMPTS_EXHAUSTED' };
```

Check state before digits. A correct code cannot succeed after expiry, consumption or exhaustion. >= means the code expires exactly at its deadline. These reasons stay internal; durable registration maps code denials to one generic INVALID_OTP response.

```ts
if (typeof code !== 'string' || !/^\d{6}$/.test(code) ||
    !timingSafeEqual(challenge.digest, this.digest(email, challenge.id, code))) {
  challenge.failedAttempts++;
  return { verified: false, reason: challenge.failedAttempts >= this.settings.maxAttempts
    ? 'ATTEMPTS_EXHAUSTED' : 'INVALID_CODE' };
}
challenge.consumed = true;
return { verified: true };
```

This function changes the supplied challenge object: a wrong code increases attempts; a correct one marks it consumed. The ternary chooses the failure reason based on the new count. It does not save anything to a database. The memory adapter holds the same object in its Map. Durable registration receives a freshly mapped record and explicitly decides when to persist changes in its transaction.

## 6. The smaller memory adapter

```ts
issue(email: string): OtpIssueResult {
  const key = this.emailKey(email);
  const issued = this.rules.issue(key, this.challenges.get(key));
  if (!issued.issued) return issued;
  this.challenges.set(key, issued.challenge);
  return { issued: true, deliveryId: issued.challenge.id, code: issued.code, expiresAt: issued.expiresAt };
}

verify(email: string, code: string): OtpVerifyResult {
  const key = this.emailKey(email);
  return this.rules.verify(key, code, this.challenges.get(key));
}
```

The challenge UUID follows one issuance into delivery. A replacement gets a new UUID. Map.get reads the previous record; Map.set replaces it. The adapter no longer implements hashing, generation, expiry or comparison itself. Its emailKey still trims surrounding whitespace as before; durable account normalization also lowercases the domain. This intentional difference is preserved rather than silently changing account keys during a refactor.

The constructor generates a process-local secret and creates OtpRules. Restart loses memory state. otp.ts re-exports its original types/defaults so existing imports keep working; source of those contracts is now otp-rules.ts.

## Test, debug and extend

Run `pnpm exec vitest run tests/identity-otp.test.ts tests/identity-otp-delivery.test.ts`. The existing tests exercise the shared rules through the memory adapter. The real PostgreSQL suite exercises the same rules through RegistrationService. Both must keep passing when a rule changes. The first Node 24 refactor run passed all 84 Identity-specific tests, including 13 database acceptance cases.

Example: at time 1000000 a code expires at 1300000 and can be replaced at 1060000. Advancing a fake clock changes a variable, not actual wall time. A correct code at expiry fails. Resending after cooldown prepares a different challenge and resets attempts.

To change an attempt rule, edit OtpRules rather than adding a special branch to the repository. Exercise: test a two-attempt configuration through the memory adapter. Explain why a successful rule decision must not be saved if account creation subsequently fails.

Implemented: shared rules, memory adapter and PostgreSQL-backed orchestration. NA-A02 adds real local session integration, explained in lesson 07. Retention, complete account/IP rate limits and real delivery remain follow-ups. The OTP-rule refactor itself needed no migration; session-enabled startup separately requires migration 002. Plaintext fake messages and process-local memory remain development-only. Follow lesson 04 for delivery, lesson 05 for age rules and lesson 06 for durable registration.


---

[Previous: Startup and HTTP](02-startup-and-http-flow.md) · [Course index](README.md) · [Next: Delivery](04-fake-mailbox-delivery.md)
