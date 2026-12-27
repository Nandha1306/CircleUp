import { expect, it, vi } from 'vitest';
import { localOtpDelivery } from '../scripts/local/otp-delivery.js';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery.js';

const env = { BREVO_API_KEY: 'invented-key', BREVO_SENDER_EMAIL: 'sender@example.org' };
const message = (recipient: string) =>
  ({ deliveryId: '00000000-0000-4000-8000-000000000001', recipient, code: '123456', expiresAt: Date.now() + 60_000 });

it('emails real addresses through Brevo and keeps them out of the local mailbox', async () => {
  const mailbox = new FakeOtpMailbox();
  const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 }));
  const delivery = localOtpDelivery(mailbox, env, async () => true, send);

  await delivery.send(message('member@example.org'));
  expect(send).toHaveBeenCalledOnce();
  expect(mailbox.read('member@example.org')).toEqual([]);

  await delivery.send(message('nandha.demo@example.test'));
  expect(send).toHaveBeenCalledOnce();
  expect(mailbox.read('nandha.demo@example.test')).toHaveLength(1);
});

it('uses only the local mailbox without a key, and refuses a key without a sender', async () => {
  const mailbox = new FakeOtpMailbox();
  expect(localOtpDelivery(mailbox, {}, async () => true)).toBe(mailbox);
  expect(() => localOtpDelivery(mailbox, { BREVO_API_KEY: 'invented-key' }, async () => true)).toThrow('SENDER');
});
