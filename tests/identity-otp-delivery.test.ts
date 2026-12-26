// Exercise the coordinator through its real local OTP lifecycle and fake delivery adapter.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryEmailOtp } from '../services/identity/src/otp.js';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery.js';
import { RequestEmailOtp } from '../services/identity/src/request-email-otp.js';

afterEach(() => vi.unstubAllEnvs());

function setup() {
  vi.stubEnv('NODE_ENV', 'test');
  let time = 1_000_000;
  const codes = ['012345', '654321', '234567'];
  const otp = new InMemoryEmailOtp({ now: () => time, generateCode: () => codes.shift()! });
  const mailbox = new FakeOtpMailbox();
  return { otp, mailbox, request: new RequestEmailOtp(otp, mailbox), advance: (ms: number) => { time += ms; } };
}

describe('OTP delivery coordination', () => {
  it('captures recipient, code and expiry while returning no plaintext to the caller', async () => {
    const { request, mailbox, otp } = setup();
    expect(await request.request(' ana@example.org ')).toEqual({ sent: true });
    expect(mailbox.read('ana@example.org')).toEqual([
      { deliveryId: expect.any(String), recipient: 'ana@example.org', code: '012345', expiresAt: 1_300_000 },
    ]);
    expect(otp.verify('ana@example.org', mailbox.read('ana@example.org')[0].code)).toEqual({ verified: true });
  });

  it('does not send again during cooldown, including concurrent requests', async () => {
    const { request, mailbox } = setup();
    const results = await Promise.all([request.request('ana@example.org'), request.request('ana@example.org')]);
    expect(results).toEqual([{ sent: true }, { sent: false, reason: 'RESEND_COOLDOWN', retryAfterMs: 60_000 }]);
    expect(mailbox.read('ana@example.org')).toHaveLength(1);
  });

  it('sends a replacement after cooldown and invalidates the original code', async () => {
    const { request, mailbox, otp, advance } = setup();
    await request.request('ana@example.org');
    advance(60_000);
    await request.request('ana@example.org');
    expect(mailbox.read('ana@example.org').map((message) => message.code)).toEqual(['012345', '654321']);
    expect(otp.verify('ana@example.org', '012345').verified).toBe(false);
    expect(otp.verify('ana@example.org', '654321').verified).toBe(true);
  });

  it('isolates recipient inboxes', async () => {
    const { request, mailbox } = setup();
    await request.request('ana@example.org');
    await request.request('ben@example.org');
    expect(mailbox.read('ana@example.org').map((message) => message.code)).toEqual(['012345']);
    expect(mailbox.read('ben@example.org').map((message) => message.code)).toEqual(['654321']);
    expect(mailbox.read('unknown@example.org')).toEqual([]);
  });

  it('protects captured messages from caller mutation and allows explicit cleanup', async () => {
    const { mailbox } = setup();
    const message = { deliveryId: 'test-id', recipient: 'ana@example.org', code: '012345', expiresAt: 1_300_000 };
    await mailbox.send(message);
    message.code = '999999';
    const copy = mailbox.read('ana@example.org');
    copy[0] = { ...copy[0], code: '888888' };
    copy.push(message);
    expect(mailbox.read('ana@example.org')).toEqual([
      { deliveryId: 'test-id', recipient: 'ana@example.org', code: '012345', expiresAt: 1_300_000 },
    ]);
    mailbox.clear();
    expect(mailbox.read('ana@example.org')).toEqual([]);
  });

  it('hides provider errors and keeps the challenge/cooldown after delivery failure', async () => {
    const { otp, advance } = setup();
    const send = vi.fn().mockRejectedValueOnce(new Error('private provider details')).mockResolvedValue(undefined);
    const request = new RequestEmailOtp(otp, { send });
    expect(await request.request('ana@example.org')).toEqual({ sent: false, reason: 'DELIVERY_FAILED' });
    expect(await request.request('ana@example.org')).toEqual({ sent: false, reason: 'RESEND_COOLDOWN', retryAfterMs: 60_000 });
    expect(send).toHaveBeenCalledTimes(1);
    // A provider can send successfully and then fail: the original code remains verifiable.
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
    advance(60_000);
    expect(await request.request('ana@example.org')).toEqual({ sent: true });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not call delivery for invalid lifecycle input', async () => {
    const { otp } = setup();
    const send = vi.fn();
    await expect(new RequestEmailOtp(otp, { send }).request(' ')).rejects.toThrow('email');
    expect(send).not.toHaveBeenCalled();
  });

  it('waits for the adapter to finish before claiming success', async () => {
    const { otp } = setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    let complete = false;
    const result = new RequestEmailOtp(otp, { send: () => pending }).request('ana@example.org');
    void result.then(() => { complete = true; });
    await Promise.resolve();
    expect(complete).toBe(false);
    finish();
    expect(await result).toEqual({ sent: true });
  });

  it('rejects production and unconfigured modes, including use after an environment change', async () => {
    const { mailbox } = setup();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    expect(() => new FakeOtpMailbox()).toThrow('local mode');
    expect(() => mailbox.read('ana@example.org')).toThrow('local mode');
    await expect(mailbox.send({ deliveryId: 'test-id', recipient: 'ana@example.org', code: '012345', expiresAt: 1 })).rejects.toThrow('local mode');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('CIRCLEUP_LOCAL', '0');
    expect(() => new FakeOtpMailbox()).toThrow('local mode');
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    expect(() => new FakeOtpMailbox()).not.toThrow();
  });
});
