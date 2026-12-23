# 04 · Fake mailbox delivery, with code

[Previous: OTP lifecycle](03-otp-lifecycle.md) · [Course index](README.md) · [Next: Registration age](05-registration-age-policy.md)

**Study goal:** Distinguish protected storage, plaintext message and HTTP reply. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


This module connects OTP issuance to an interchangeable delivery adapter. It captures messages locally. Lesson 02 now connects it to registration HTTP routes; actual email delivery remains pending; real local login sessions are implemented in lesson 07. See [the source contract/mailbox](../../../services/identity/src/otp-delivery.ts), [coordinator](../../../services/identity/src/request-email-otp.ts) and [tests](../../../tests/identity-otp-delivery.test.ts).

## Before reading the code

If TypeScript is new, start with [lesson 00](00-reading-typescript.md). Read this lesson in three passes: understand the three objects below, follow the concrete request, then inspect the numbered source blocks. You do not need to memorize all the syntax in one sitting.

| Object | Plain-language job | What it remembers |
| --- | --- | --- |
| InMemoryEmailOtp (isolated examples) | Uses shared rules to make a code and validate submitted digits. | Protected challenge, expiry, failures and used state. |
| FakeOtpMailbox | Acts as a pretend delivery destination we can inspect. | Plaintext messages in a local array. |
| RequestEmailOtp | Connects making the code with sending it. | References to the other two objects. |

“Adapter” here means an object with a send method that matches our interface. “Coordinator” means the class that calls the lifecycle and adapter in order. Neither term is a special Fastify feature.

## Where Fastify fits

The flow is browser request → Fastify route → coordinator → lifecycle/mailbox → route response. Lesson 02 connects [routes.ts](../../../services/identity/src/routes.ts) to the PostgreSQL implementation from lesson 06. The route translates decisions into the API contract; the coordinator still does not know about HTTP status codes. Read this lesson first for the smaller delivery logic, then follow the connected HTTP flow in lesson 02.

## Follow one request with actual values

Use the deterministic values from our tests; real code generation is random.

| Step | Code being called | Value or effect |
| --- | --- | --- |
| 1 | request.request(' ana@example.org ') | Starts an asynchronous request. |
| 2 | otp.issue(email) | Trims the email key and reads fake time 1000000. |
| 3 | lifecycle generator | Selects '012345'; expiry is 1000000 + 300000 = 1300000. |
| 4 | lifecycle stores challenge | Saves protected code data and a resend deadline of 1060000. |
| 5 | delivery.send(...) | Receives { recipient: 'ana@example.org', code: '012345', expiresAt: 1300000 }. |
| 6 | fake mailbox | Copies that message into its array. No email leaves the machine. |
| 7 | coordinator returns | Caller receives only { sent: true }. |
| 8 | mailbox.read('ana@example.org') | Trusted test code retrieves a copy of the captured message. |

If the same email immediately requests again, issue returns RESEND_COOLDOWN with 60000 milliseconds remaining. The coordinator returns early and the mailbox still contains just one message. If send rejects instead, the coordinator returns DELIVERY_FAILED and the challenge stays in the lifecycle.

## Request flow

```text
await coordinator.request(email)
 → lifecycle.issue(email)
 → cooldown? return without sending
 → await adapter.send(recipient, code, expiry)
 → sent: true OR DELIVERY_FAILED

Trusted local/test code → mailbox.read(recipient) → captured message copies
```

The lifecycle keeps protected challenge records. The fake mailbox deliberately keeps plaintext message contents for inspection. Neither the mailbox nor the delivery result belongs in an HTTP response or log.

## 1. Describe the contract

```ts
export interface OtpEmail {
  readonly recipient: string;
  readonly code: string;
  readonly expiresAt: number;
}

export interface OtpDelivery {
  send(message: OtpEmail): Promise<void>;
}
```

An interface describes what an implementation must provide. OtpEmail contains the minimum delivery data: destination, digits and expiry in epoch milliseconds. readonly prevents ordinary reassignment through TypeScript; it does not encrypt or erase values.

Promise<void> means send finishes asynchronously without a useful returned value. Successful completion means the adapter accepted its work. A rejected promise signals failure. It does not promise actual receipt by an email user. A future provider or Notifications handoff adapter can implement the same interface without changing the OTP algorithm.

## 2. Restrict the fake adapter to local/test use

```ts
export class FakeOtpMailbox implements OtpDelivery {
  private readonly messages: OtpEmail[] = [];

  private assertLocal(): void {
    if (process.env.NODE_ENV === 'production' ||
        (process.env.NODE_ENV !== 'test' && process.env.CIRCLEUP_LOCAL !== '1')) {
      throw new Error('Fake OTP mailbox requires test or non-production local mode');
    }
  }

  constructor() {
    this.assertLocal();
  }
```

implements checks that this class matches OtpDelivery. OtpEmail[] is an array of messages. The array starts empty and remains in memory. Environment variables are strings: CIRCLEUP_LOCAL must equal '1', not the number 1.

The first condition always rejects production. Otherwise, tests are allowed, and other environments require explicit local mode. Every public operation checks again so changing the environment after construction does not keep the fake enabled. This guard is an accidental-configuration safeguard, not a security boundary against someone controlling the process.

## 3. Capture a copy and inspect recipient-scoped copies

```ts
async send(message: OtpEmail): Promise<void> {
  this.assertLocal();
  this.messages.push({ ...message });
}

read(recipient: string): OtpEmail[] {
  this.assertLocal();
  return this.messages.filter((message) => message.recipient === recipient.trim())
    .map((message) => ({ ...message }));
}

clear(): void {
  this.assertLocal();
  this.messages.length = 0;
}
```

async wraps completion in a Promise even though this fake does not perform network I/O. push appends a message. The spread expression { ...message } makes a shallow copy; it is enough here because fields are primitive strings/numbers. It prevents a caller modifying its original object from altering captured evidence.

filter selects matching recipients, and map creates fresh returned objects. For example, if the array has one message for Ana and one for Ben, read('ana@example.org') first keeps only Ana's message, then copies it. A test can edit its result without rewriting mailbox history. Recipient filtering is not authorization: any trusted code with this object can ask for another recipient. clear empties the array to release captured references; it does not guarantee secure erasure from memory. There is no automatic cleanup, disk storage or HTTP inbox.

## 4. Inject dependencies into the coordinator

```ts
export type RequestEmailOtpResult =
  | { sent: true }
  | { sent: false; reason: 'RESEND_COOLDOWN'; retryAfterMs: number }
  | { sent: false; reason: 'DELIVERY_FAILED' };

export class RequestEmailOtp {
  constructor(
    private readonly otp: OtpIssuer,
    private readonly delivery: OtpDelivery,
  ) {}
```

OtpIssuer, imported from otp-rules.ts, names the small interface requiring issue(email). Its result may be immediate or a Promise. The coordinator awaits either shape and does not need verification or access to stored challenges. Type-only imports disappear from emitted JavaScript; the caller provides real objects at construction.

private readonly in constructor parameters is shorthand for declaring and assigning fields. This is dependency injection: the coordinator receives the lifecycle and adapter rather than creating a specific provider internally. Its result union deliberately excludes plaintext code, expiry and recipient.

The name RequestEmailOtp describes the class. In the tests, const request = new RequestEmailOtp(...) creates an instance named request. Therefore request.request(email) means “call the request method on the instance stored in the request variable.” It is not recursion or an HTTP library call.

## 5. Coordinate issuance and asynchronous sending

```ts
async request(email: string): Promise<RequestEmailOtpResult> {
  const issued = await this.otp.issue(email);
  if (!issued.issued) {
    return { sent: false, reason: issued.reason, retryAfterMs: issued.retryAfterMs };
  }
  try {
    await this.delivery.send({ recipient: email.trim(), code: issued.code, expiresAt: issued.expiresAt });
    return { sent: true };
  } catch {
    return { sent: false, reason: 'DELIVERY_FAILED' };
  }
}
```

Issuance completes before delivery begins. The memory lifecycle sets cooldown synchronously; the PostgreSQL store uses a transaction lock for cross-instance serialization. An active cooldown returns without invoking the adapter. Await works with either a plain result or a Promise, avoiding accidental sends before durable issuance commits.

await pauses this request's continuation until sending resolves or rejects; it does not block the entire server. Returning sent: true before await would incorrectly claim success while the adapter was still pending. catch converts adapter failure into a stable internal decision without returning its error message, which might contain credentials or provider details. Lifecycle input/configuration errors occur outside try, so they still reject the async request for a future boundary to handle.

Read the method aloud as: “Ask the lifecycle for a code. If it refuses because of cooldown, stop. Otherwise send its digits to the trimmed recipient. Wait for sending to finish. Return success if it completes, or a delivery failure if it throws.” That is the whole coordinator's business logic.

If sending fails, the challenge remains valid and the resend cooldown stays active. A provider could send the email and fail while acknowledging it. Rolling back blindly would invalidate a code the user actually received. The current trade-off is that a genuinely failed delivery also requires waiting for cooldown. No automatic retry is implemented.

## 6. Walk through a local example

```ts
// In tests NODE_ENV=test is already set. Other local runs require CIRCLEUP_LOCAL=1.
const otp = new InMemoryEmailOtp();
const mailbox = new FakeOtpMailbox();
const coordinator = new RequestEmailOtp(otp, mailbox);

const result = await coordinator.request('ana@example.org');
// result: { sent: true }, with no code exposed.
const messages = mailbox.read('ana@example.org');
// Trusted inspection only: messages[0] contains recipient, code and expiresAt.
const verified = otp.verify('ana@example.org', messages[0].code);
// verified: { verified: true }.
mailbox.clear();
```

Reuse these instances: constructing a new lifecycle for verification loses the original challenge. This example skips real user interaction to show the data path. No real email is sent. Expiry is an exact instant and remains independent of calendar timezone.

## 7. Read a failure test

```ts
const send = vi.fn().mockRejectedValueOnce(new Error('private provider details')).mockResolvedValue(undefined);
const request = new RequestEmailOtp(otp, { send });
expect(await request.request('ana@example.org')).toEqual({ sent: false, reason: 'DELIVERY_FAILED' });
expect(await request.request('ana@example.org')).toEqual({ sent: false, reason: 'RESEND_COOLDOWN', retryAfterMs: 60_000 });
expect(send).toHaveBeenCalledTimes(1);
```

vi.fn creates a test function. mockRejectedValueOnce simulates the first asynchronous send failing; mockResolvedValue makes subsequent actual sends succeed. The second request is blocked before sending, proving failure did not erase the cooldown. Other tests verify that the challenge remains usable, sending can resume after cooldown, recipient isolation, message-copy integrity, expiry contents, replacement and environment guards.

## Run, troubleshoot and modify

From the root, with project dependencies installed:

```sh
pnpm exec vitest run tests/identity-otp-delivery.test.ts tests/identity-otp.test.ts tests/identity-registration-age.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint services/identity/src/otp-delivery.ts services/identity/src/request-email-otp.ts tests/identity-otp-delivery.test.ts
```

Expect the focused tests to pass and lint/types to exit without errors. If the mailbox guard throws, check NODE_ENV and CIRCLEUP_LOCAL. An empty inbox can mean wrong recipient, a different mailbox instance, cooldown or failed delivery. Do not print message objects to diagnose real users.

To extend delivery, implement OtpDelivery.send in a separate adapter and inject it into RequestEmailOtp. Preserve code-free results, keep provider credentials outside code and add tests for rejection. Do not call this ready for real email merely because the interface compiles.

Exercise: inject an adapter that succeeds for one recipient and rejects for another; prove the successful recipient's captured messages are unaffected. Explain aloud: What does await guarantee here? Why do we copy mailbox messages? Why preserve a code after a send error? What changes when a provider can hang?

## Current status and planned extension

| Area | Implemented now | Planned change and trigger |
| --- | --- | --- |
| Delivery | Guarded local message capture | Real Notifications adapter after secure recipient/content handoff is agreed with Niviya. The event deliveryId alone is insufficient. |
| Failure | Stable failure result; challenge and cooldown retained | Durable delivery receipts, bounded timeouts and retries once provider behavior and idempotency are agreed. A hung adapter currently leaves the request pending. |
| Storage | Memory lifecycle remains available; PostgreSQL challenges and atomic account creation added in lesson 06. Fake inbox remains process-local plaintext. | Outbox/retry storage and atomic real sessions remain later work. Clear local inboxes between tests/demos. |
| API | Request/verify endpoints are connected in lesson 02, with runtime validation, uniform request responses and a session-shaped fixture. | Real session/cookie handling is NA-A02. |

Slow delivery may outlive a code or arrive after its replacement; the lifecycle still accepts only its current unexpired challenge. Handling delivery ordering/cancellation and account/IP abuse limits remains future work. The fake mailbox does not render an email template or prove provider deliverability.

Update this same guide and related comments when each extension ships. Record new verification and migration impact rather than leaving planned behavior written as implemented.

## Verification record

Verified locally: all nine delivery tests pass, together with 20 lifecycle and 30 registration-age cases (59 total). Root TypeScript checking and focused ESLint for both new modules and the delivery tests pass. These checks used Node 22.14.0; Node 24 hosted verification remains pending. This increment does not verify HTTP, actual email, database integration or complete NA-A01.


---

[Previous: OTP lifecycle](03-otp-lifecycle.md) · [Course index](README.md) · [Next: Registration age](05-registration-age-policy.md)
