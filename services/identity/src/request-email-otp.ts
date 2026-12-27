// Coordinates issuance and delivery; routes map these decisions to HTTP, while durable retries remain planned.
import type { OtpIssuer } from './otp-rules.js';
import type { OtpDelivery } from './otp-delivery.js';

/** Whether a code was sent, and if not why. */
export type RequestEmailOtpResult =
  | { sent: true }
  | { sent: false; reason: 'RESEND_COOLDOWN'; retryAfterMs: number }
  | { sent: false; reason: 'DELIVERY_FAILED' };

/** Accepts synchronous local or asynchronous durable issuance through the same delivery flow. */
export class RequestEmailOtp {
  /** Remember the issuance provider and delivery adapter so this flow works with memory or PostgreSQL. */
  constructor(
    private readonly otp: OtpIssuer,
    private readonly delivery: OtpDelivery,
  ) {}

  /** Await issuance, skip sending during cooldown, then deliver without returning code digits to the caller. */
  async request(email: string): Promise<RequestEmailOtpResult> {
    const issued = await this.otp.issue(email);

    if (!issued.issued) {
      return { sent: false, reason: issued.reason, retryAfterMs: issued.retryAfterMs };
    }

    try {
      await this.delivery.send({
        deliveryId: issued.deliveryId,
        recipient: email.trim(),
        code: issued.code,
        expiresAt: issued.expiresAt,
      });

      // Do not let the plaintext delivery object escape into a future HTTP response.
      return { sent: true };
    } catch {
      // A provider may have delivered before failing. Keep the challenge/cooldown; do not retry blindly.
      return { sent: false, reason: 'DELIVERY_FAILED' };
    }
  }
}
