import { describe, expect, it } from 'vitest';
import {
  BrevoDeliveryError,
  createBrevoMailer,
  createBrevoMailerFromEnv,
  resolveMailer,
} from '../services/notifications/src/brevo.js';
import { deliver, type Job } from '../services/notifications/src/delivery.js';

describe('Brevo transactional mailer adapter', () => {
  it('fails closed when BREVO_API_KEY or BREVO_SENDER_EMAIL is missing', () => {
    expect(() => createBrevoMailerFromEnv({})).toThrow('BREVO_API_KEY is required');
    expect(() =>
      createBrevoMailerFromEnv({ BREVO_API_KEY: 'secret-key', BREVO_SENDER_EMAIL: 'invalid' }),
    ).toThrow('BREVO_SENDER_EMAIL must be a valid email address');
    expect(() => createBrevoMailer({
      apiKey: 'secret-key', senderEmail: 'noreply@circleup.test', senderName: 'CircleUp\nBcc: x',
    })).toThrow('BREVO_SENDER_NAME is invalid');
  });

  it('sends transactional email and accepts 201/202 responses without leaking secrets', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};
    let capturedRedirect = '';

    const mailer = createBrevoMailer({
      apiKey: 'xkeysib-test-secret',
      senderEmail: 'noreply@circleup.test',
      senderName: 'CircleUp',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        capturedRedirect = init?.redirect ?? '';
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ messageId: '<msg-1>' }), { status: 201 });
      }) as typeof fetch,
    });

    await mailer.send('otp.requested:123', {
      recipient: 'user@example.test',
      subject: 'Your CircleUp code',
      text: 'Code: 123456',
      expiresAt: Date.now() + 60_000,
    });

    expect(capturedUrl).toBe('https://api.brevo.com/v3/smtp/email');
    expect(capturedRedirect).toBe('error');
    expect(capturedHeaders['api-key']).toBe('xkeysib-test-secret');
    expect(capturedBody.sender).toEqual({ email: 'noreply@circleup.test', name: 'CircleUp' });
    expect(capturedBody.to).toEqual([{ email: 'user@example.test' }]);
    expect(capturedBody.subject).toBe('Your CircleUp code');
    expect(capturedBody.textContent).toBe('Code: 123456');
  });

  it('distinguishes retryable (429, 5xx, network/timeout) from permanent (4xx) errors without leaking PII', async () => {
    const makeWithStatus = (status: number) =>
      createBrevoMailer({
        apiKey: 'secret-api-key',
        senderEmail: 'noreply@circleup.test',
        fetchImpl: (async () =>
          new Response(JSON.stringify({ message: 'sensitive-recipient@example.test' }), {
            status,
          })) as typeof fetch,
      });

    await expect(
      makeWithStatus(429).send('k1', {
        recipient: 'p@example.test',
        subject: 'S',
        text: 'OTP 999999',
        expiresAt: Date.now() + 60_000,
      }),
    ).rejects.toMatchObject({ retryable: true, statusCode: 429 });

    await expect(
      makeWithStatus(503).send('k2', {
        recipient: 'p@example.test',
        subject: 'S',
        text: 'OTP 999999',
        expiresAt: Date.now() + 60_000,
      }),
    ).rejects.toMatchObject({ retryable: true, statusCode: 503 });

    try {
      await makeWithStatus(400).send('k3', {
        recipient: 'p@example.test',
        subject: 'S',
        text: 'OTP 999999',
        expiresAt: Date.now() + 60_000,
      });
    } catch (err) {
      expect(err).toBeInstanceOf(BrevoDeliveryError);
      const bErr = err as BrevoDeliveryError;
      expect(bErr.retryable).toBe(false);
      expect(bErr.statusCode).toBe(400);
      expect(bErr.message).not.toContain('secret-api-key');
      expect(bErr.message).not.toContain('sensitive-recipient');
      expect(bErr.message).not.toContain('999999');
    }

    const timeoutMailer = createBrevoMailer({
      apiKey: 'secret-api-key',
      senderEmail: 'noreply@circleup.test',
      fetchImpl: (async () => {
        const err = new Error('timeout');
        err.name = 'TimeoutError';
        throw err;
      }) as unknown as typeof fetch,
    });
    await expect(
      timeoutMailer.send('k4', {
        recipient: 'p@example.test',
        subject: 'S',
        text: 'OTP 999999',
        expiresAt: Date.now() + 60_000,
      }),
    ).rejects.toMatchObject({ retryable: true });

    const networkMailer = createBrevoMailer({
      apiKey: 'secret-api-key',
      senderEmail: 'noreply@circleup.test',
      fetchImpl: (async () => {
        throw new Error('ECONNRESET');
      }) as unknown as typeof fetch,
    });
    await expect(
      networkMailer.send('k5', {
        recipient: 'p@example.test',
        subject: 'S',
        text: 'OTP 999999',
        expiresAt: Date.now() + 60_000,
      }),
    ).rejects.toMatchObject({ retryable: true });
  });

  it('resolveMailer captures mail only in explicit non-production local mode', () => {
    const devMailer = resolveMailer({ NODE_ENV: 'development', CIRCLEUP_LOCAL: '1' });
    const letter = {
      recipient: 'local@example.test', subject: 'Test', text: 'No network', expiresAt: Date.now() + 60_000,
    };
    return expect(devMailer.send('local-key', letter)).resolves.toBeUndefined();
  });

  it('requires configured Brevo outside explicit non-production local mode', () => {
    expect(() => resolveMailer({ NODE_ENV: 'staging', CIRCLEUP_LOCAL: '1' })).toThrow('BREVO_API_KEY');
    expect(() => resolveMailer({ NODE_ENV: 'production' })).toThrow('BREVO_API_KEY is required');
    expect(() => resolveMailer({ NODE_ENV: 'development' })).toThrow('BREVO_API_KEY is required');
    expect(() => resolveMailer({ NODE_ENV: 'production', CIRCLEUP_LOCAL: '1' })).toThrow(
      'BREVO_API_KEY is required',
    );
  });

  it('makes permanent provider failures terminal for OTP and invitation deliveries', async () => {
    const permanentMail = { send: async () => { throw new BrevoDeliveryError(false, 400); } };
    const resolve = async () => ({
      recipient: 'p@example.test', subject: 'S', text: 'T', expiresAt: Date.now() + 60_000,
    });
    const base: Job = {
      event_id: 'event', kind: 'otp.requested', reference_id: 'reference', attempts: 1,
    };

    await expect(deliver(base, resolve, permanentMail)).resolves.toBe('failed');
    await expect(deliver({ ...base, kind: 'invite.created' }, resolve, permanentMail)).resolves.toBe('failed');

    const transientMail = { send: async () => { throw new BrevoDeliveryError(true, 503); } };
    await expect(deliver({ ...base, kind: 'invite.created' }, resolve, transientMail)).resolves.toBe('pending');
  });

  it('marks BrevoDeliveryError(false) non-retryable and BrevoDeliveryError(true) retryable', () => {
    const permanent = new BrevoDeliveryError(false, 400, 'Permanent');
    const transient = new BrevoDeliveryError(true, 429, 'Transient');
    expect(permanent.retryable).toBe(false);
    expect(transient.retryable).toBe(true);
  });
});
