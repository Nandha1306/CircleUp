import { BrevoOtpDelivery, type BrevoOtpConfig } from '../../services/identity/src/brevo-otp.js';
import type { FakeOtpMailbox, OtpDelivery } from '../../services/identity/src/otp-delivery.js';

/** Send real emails once a Brevo key is set; demo accounts always use the local mailbox. */
export function localOtpDelivery(
  mailbox: FakeOtpMailbox,
  env: NodeJS.ProcessEnv,
  canDeliver: BrevoOtpConfig['canDeliver'],
  fetchImpl?: typeof fetch,
): OtpDelivery {
  if (!env.BREVO_API_KEY) return mailbox;

  const brevo = new BrevoOtpDelivery({
    apiKey: env.BREVO_API_KEY,
    senderEmail: env.BREVO_SENDER_EMAIL ?? '',
    senderName: env.BREVO_SENDER_NAME,
    canDeliver,
    fetchImpl,
  });

  return {
    send: message =>
      (message.recipient.toLowerCase().endsWith('@example.test') ? mailbox : brevo).send(message),
  };
}
