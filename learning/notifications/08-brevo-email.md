# 08. Identity OTP email through Brevo

[Previous lesson](06-payment-reminders.md) ? [Index](README.md) ? [Next, Identity startup](../services/identity/02-startup-and-http-flow.md)

## Before and after

The local demo still uses a guarded in-memory mailbox. Previously the
standalone server only constructed dependencies for a demo. Now non-local
Identity requires a configured sender, private transport and database before
serving requests. No migration, new RPC, event or change to the public OTP API
is required. Groups invitation delivery stays separate.

## Follow one challenge

[OtpRules](../../services/identity/src/otp-rules.ts) already makes a UUID,
a random identifier for one challenge. The
[registration transaction](../../services/identity/src/registration/service.ts)
stores the digest and that identifier. The result carries the same identifier
to the trusted [coordinator](../../services/identity/src/request-email-otp.ts).

```ts
await this.delivery.send({
  deliveryId: issued.deliveryId,
  recipient: email.trim(),
  code: issued.code,
  expiresAt: issued.expiresAt,
});
```

`await` waits for the adapter to finish. The caller gets an acceptance result,
never the message. For example, request A produces ID A. A second request
during cooldown produces no send. After cooldown a replacement produces ID B
and invalidates A. Even if the same message is handed off again, the adapter
uses its original ID. No automatic retry loop or plaintext queue is added.

[BrevoOtpDelivery](../../services/identity/src/brevo-otp.ts) checks expiry,
then checks the saved challenge under the existing per-email lock. Missing,
replaced, consumed, exhausted and expired challenges fail closed. The lock
is released before network I/O. Remaining lifetime caps the request timeout.
An already dispatched email cannot be recalled. A replacement invalidates
the original code even if its email arrives late.

```ts
headers: {
  idempotencyKey: message.deliveryId,
},
```

This is a field in the JSON body of the fixed HTTPS request. Redirects are
refused. [Brevo documents a UUID and a 30-minute duplicate window for batch
emails](https://developers.brevo.com/docs/heterogenous-versions-batch-emails).
Its example includes one recipient. Single-message deduplication has not been
verified live. The Notifications adapter's X-CircleUp-Delivery-Key is a custom
correlation header. Neither path promises exactly-once receipt.

## Failures and testing

A successful API response means acceptance by the provider. An ambiguous
timeout can happen after acceptance. Identity returns a generic delivery
failure and keeps the existing cooldown and verification rules. A later user
request can issue a replacement. Do not retry a saved email body or log the
message, API key, recipient, digits or provider response.

The [Notifications mailer](../../services/notifications/src/brevo.ts) remains
separate from direct Identity delivery. The old identityEmail helper remains
test-only. Do not enqueue an OTP event alongside the direct send. Invitation
routing and protected content are outside this change.

Run `pnpm exec vitest run tests/identity-brevo-otp.test.ts tests/notifications-brevo.test.ts tests/notification-delivery.test.ts`
with synthetic data and stubbed HTTP. The isolated PostgreSQL tests verify
challenge replacement and consumption. Neither proves delivery to a mailbox.
See the [DevOps handoff](../../services/identity/README.md#brevo-runtime-handoff)
for deployment requirements. If startup fails, check the presence of each
setting without printing values. A failed TLS check must be fixed at the
certificate or network boundary.

Exercise ? explain why retrying a timed-out request with a fresh UUID could
deliver a second email, and why a new challenge must have a different ID.
