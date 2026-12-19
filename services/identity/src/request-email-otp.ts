// Coordinates code issuance and delivery; HTTP mapping and durable retries belong to later increments.
import type { InMemoryEmailOtp } from './otp.js';
import type { OtpDelivery } from './otp-delivery.js';

export type RequestEmailOtpResult =
  | { sent: true }
  | { sent: false; reason: 'RESEND_COOLDOWN'; retryAfterMs: number }
  | { sent: false; reason: 'DELIVERY_FAILED' };

/** Depends only on issue(), allowing a future lifecycle store to replace the local implementation. */
export class RequestEmailOtp {
  constructor(
    private readonly otp: Pick<InMemoryEmailOtp, 'issue'>,
    private readonly delivery: OtpDelivery,
  ) {}

  async request(email: string): Promise<RequestEmailOtpResult> {
    const issued = this.otp.issue(email);
    if (!issued.issued) {
      return { sent: false, reason: issued.reason, retryAfterMs: issued.retryAfterMs };
    }
    try {
      await this.delivery.send({ recipient: email.trim(), code: issued.code, expiresAt: issued.expiresAt });
      // Do not let the plaintext delivery object escape into a future HTTP response.
      return { sent: true };
    } catch {
      // A provider may have delivered before failing. Keep the challenge/cooldown; do not retry blindly.
      return { sent: false, reason: 'DELIVERY_FAILED' };
    }
  }
}
