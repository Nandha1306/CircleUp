import { localMailbox } from './delivery.js';
import type { Letter, Mailer } from './delivery.js';

export interface BrevoConfig {
  apiKey: string;
  senderEmail: string;
  senderName?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class BrevoDeliveryError extends Error {
  constructor(
    public readonly retryable: boolean,
    public readonly statusCode?: number,
    message = 'Email delivery failed',
  ) {
    super(message);
  }
}

/**
 * Create a Brevo transactional email `Mailer` (`POST /v3/smtp/email`).
 * Fails closed when `apiKey` or `senderEmail` is missing.
 * Never includes API keys, recipient addresses, OTPs, or raw provider bodies in errors.
 */
export function createBrevoMailer(config: BrevoConfig): Mailer {
  const apiKey = config.apiKey.trim();
  const senderEmail = config.senderEmail.trim();
  const senderName = config.senderName?.trim();
  const endpoint = 'https://api.brevo.com/v3/smtp/email';
  const timeoutMs = config.timeoutMs ?? 5000;
  const fetchFn = config.fetchImpl ?? fetch;

  if (!apiKey) {
    throw new Error('BREVO_API_KEY is required');
  }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(senderEmail)) {
    throw new Error('BREVO_SENDER_EMAIL must be a valid email address');
  }
  if (senderName && (senderName.length > 100 || /[\r\n\0]/.test(senderName))) {
    throw new Error('BREVO_SENDER_NAME is invalid');
  }

  return {
    async send(key: string, letter: Letter): Promise<void> {
      let response: Response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'accept': 'application/json',
            'content-type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify({
            sender: senderName ? { email: senderEmail, name: senderName } : { email: senderEmail },
            to: [{ email: letter.recipient }],
            subject: letter.subject,
            textContent: letter.text,
            headers: {
              'X-CircleUp-Delivery-Key': key,
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
          throw new BrevoDeliveryError(true, undefined, 'Brevo request timed out');
        }
        throw new BrevoDeliveryError(true, undefined, 'Brevo network failure');
      }

      if (response.status === 200 || response.status === 201 || response.status === 202) {
        return;
      }

      if (response.status === 429 || response.status >= 500) {
        throw new BrevoDeliveryError(
          true,
          response.status,
          `Brevo transient error (${response.status})`,
        );
      }

      throw new BrevoDeliveryError(
        false,
        response.status,
        `Brevo permanent error (${response.status})`,
      );
    },
  };
}

/** Resolve Brevo mailer from environment; fails closed if required variables are missing. */
export function createBrevoMailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  return createBrevoMailer({
    apiKey: env.BREVO_API_KEY ?? '',
    senderEmail: env.BREVO_SENDER_EMAIL ?? '',
    senderName: env.BREVO_SENDER_NAME,
  });
}

/**
 * Select the runtime mailer:
 * - Explicit local development or test mode always captures mail and never calls Brevo.
 * - Otherwise Brevo is required; incomplete configuration fails closed.
 */
export function resolveMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  if ((env.NODE_ENV === 'development' || env.NODE_ENV === 'test') && env.CIRCLEUP_LOCAL === '1') {
    return localMailbox();
  }
  return createBrevoMailerFromEnv(env);
}
