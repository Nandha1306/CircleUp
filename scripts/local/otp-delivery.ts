import { BrevoOtpDelivery, type BrevoOtpConfig } from '../../services/identity/src/brevo-otp.js';
import { createBrevoMailerFromEnv } from '../../services/notifications/src/brevo.js';
import type { Mailer } from '../../services/notifications/src/delivery.js';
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

/** Invitation emails follow the same rule: demo addresses stay here, real ones need a Brevo key. */
export function localInviteMailer(mailbox: Mailer, env: NodeJS.ProcessEnv): Mailer {
  const brevo = env.GROUPS_INVITE_EMAILS === '1' && env.BREVO_API_KEY
    ? createBrevoMailerFromEnv(env) : undefined;

  return {
    send: async (key, letter) => {
      if (letter.recipient.endsWith('@example.test')) return mailbox.send(key, letter);
      if (!brevo) throw Error('Real invitation emails are off');

      return brevo.send(key, letter);
    },
  };
}
