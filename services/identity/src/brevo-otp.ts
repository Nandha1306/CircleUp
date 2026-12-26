import type { OtpDelivery, OtpEmail } from './otp-delivery.js';

export interface BrevoOtpConfig {
  apiKey: string;
  senderEmail: string;
  senderName?: string;
  canDeliver: (email: string, deliveryId: string) => Promise<boolean>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class BrevoOtpError extends Error {
  constructor(
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    message = 'OTP email delivery failed',
  ) {
    super(message);
  }
}

/**
 * Direct Identity delivery, one attempt per request.
 * - Rejects expired OTPs before sending.
 * - A replacement challenge gets a new UUID. A repeated handoff keeps the same UUID.
 * - Never logs or includes API keys, recipient emails, OTP codes, or raw provider responses in errors.
 */
export class BrevoOtpDelivery implements OtpDelivery {
  private readonly apiKey: string;
  private readonly senderEmail: string;
  private readonly senderName?: string;
  private readonly canDeliver: BrevoOtpConfig['canDeliver'];
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: BrevoOtpConfig) {
    this.apiKey = config.apiKey.trim();
    this.senderEmail = config.senderEmail.trim();
    this.senderName = config.senderName?.trim();
    this.canDeliver = config.canDeliver;
    this.timeoutMs = config.timeoutMs ?? 5000;
    this.fetchFn = config.fetchImpl ?? fetch;

    if (this.senderName && (this.senderName.length > 100 || /[\r\n\0]/.test(this.senderName))) {
      throw new Error('BREVO_SENDER_NAME is invalid');
    }
    if (!this.apiKey) {
      throw new Error('BREVO_API_KEY is required');
    }
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(this.senderEmail)) {
      throw new Error('BREVO_SENDER_EMAIL must be a valid email address');
    }
  }

  async send(message: OtpEmail): Promise<void> {
    if (!Number.isFinite(message.expiresAt) || message.expiresAt <= Date.now()) {
      throw new BrevoOtpError(false, undefined, 'Expired OTP email request');
    }

    if (!(await this.canDeliver(message.recipient, message.deliveryId))) {
      throw new BrevoOtpError(false, undefined, 'Inactive OTP email request');
    }
    const remaining = message.expiresAt - Date.now();
    if (remaining <= 0) throw new BrevoOtpError(false, undefined, 'Expired OTP email request');

    let response: Response;
    try {
      response = await this.fetchFn('https://api.brevo.com/v3/smtp/email', {
        redirect: 'error',
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': this.apiKey,
        },
        body: JSON.stringify({
          sender: this.senderName
            ? { email: this.senderEmail, name: this.senderName }
            : { email: this.senderEmail },
          to: [{ email: message.recipient }],
          subject: 'Your CircleUp verification code',
          textContent: `Your CircleUp verification code is ${message.code}. It expires soon.`,
          headers: {
            idempotencyKey: message.deliveryId,
          },
        }),
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, remaining)),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new BrevoOtpError(true, undefined, 'Brevo OTP request timed out');
      }
      throw new BrevoOtpError(true, undefined, 'Brevo OTP network failure');
    }

    if (response.status === 200 || response.status === 201 || response.status === 202) {
      return;
    }

    if (response.status === 429 || response.status >= 500) {
      throw new BrevoOtpError(true, response.status, `Brevo OTP transient error (${response.status})`);
    }

    throw new BrevoOtpError(false, response.status, `Brevo OTP permanent error (${response.status})`);
  }
}

export function resolveOtpDelivery(
  env: NodeJS.ProcessEnv,
  localFallback: () => OtpDelivery,
  canDeliver: BrevoOtpConfig['canDeliver'],
): OtpDelivery {
  if (env.IDENTITY_DEMO_MODE === '1' || env.CIRCLEUP_LOCAL === '1') {
    if (env.NODE_ENV === 'production' || env.IDENTITY_DEMO_MODE !== '1' || env.CIRCLEUP_LOCAL !== '1') {
      throw new Error('Identity fixtures require explicit non-production demo mode');
    }
    return localFallback();
  }

  return new BrevoOtpDelivery({
    apiKey: env.BREVO_API_KEY ?? '',
    senderEmail: env.BREVO_SENDER_EMAIL ?? '',
    senderName: env.BREVO_SENDER_NAME,
    canDeliver,
  });
}
