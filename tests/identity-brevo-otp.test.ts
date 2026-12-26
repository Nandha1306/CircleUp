import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { identityGrpcHost, startIdentity } from '../services/identity/src/bootstrap.js';
import { InMemoryEmailOtp } from '../services/identity/src/otp.js';
import { RequestEmailOtp } from '../services/identity/src/request-email-otp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrevoOtpDelivery,
  BrevoOtpError,
  resolveOtpDelivery,
} from '../services/identity/src/brevo-otp.js';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery.js';

describe('Identity BrevoOtpDelivery', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('rejects expired OTPs before calling Brevo', async () => {
    let called = false;
    const delivery = new BrevoOtpDelivery({
      canDeliver: async () => true,
      apiKey: 'secret-key',
      senderEmail: 'noreply@circleup.test',
      fetchImpl: (async () => {
        called = true;
        return new Response('{}', { status: 201 });
      }) as typeof fetch,
    });

    await expect(
      delivery.send({
        deliveryId: randomUUID(),
        recipient: 'user@example.test',
        code: '123456',
        expiresAt: Date.now() - 1000,
      }),
    ).rejects.toMatchObject({ retryable: false });
    expect(called).toBe(false);
  });

  it('sends valid OTPs and redacts secrets/OTP/email from errors', async () => {
    const delivery = new BrevoOtpDelivery({
      canDeliver: async () => true,
      apiKey: 'secret-key',
      senderEmail: 'noreply@circleup.test',
      fetchImpl: (async () =>
        new Response(JSON.stringify({ message: 'user@example.test 654321' }), {
          status: 400,
        })) as typeof fetch,
    });

    expect.assertions(5);
    try {
      await delivery.send({
        deliveryId: randomUUID(),
        recipient: 'user@example.test',
        code: '654321',
        expiresAt: Date.now() + 60_000,
      });
    } catch (err) {
      expect(err).toBeInstanceOf(BrevoOtpError);
      const bErr = err as BrevoOtpError;
      expect(bErr.retryable).toBe(false);
      expect(bErr.message).not.toContain('secret-key');
      expect(bErr.message).not.toContain('654321');
      expect(bErr.message).not.toContain('user@example.test');
    }
  });

  const credentials = { apiKey: 'fixture-key', senderEmail: 'noreply@circleup.test' };
  const current = async () => true;

  it('uses a stable UUID on repeated handoff and refuses superseded work', async () => {
    const id = randomUUID();
    let active = id;
    const keys: string[] = [];
    const delivery = new BrevoOtpDelivery({
      ...credentials,
      canDeliver: async (_, deliveryId) => deliveryId === active,
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://api.brevo.com/v3/smtp/email');
        expect(init?.redirect).toBe('error');
        keys.push(JSON.parse(String(init?.body)).headers.idempotencyKey);
        return new Response(null, { status: 201 });
      },
    });
    const message = {
      deliveryId: id, recipient: 'test@example.test', code: '654321', expiresAt: Date.now() + 60_000,
    };
    await delivery.send(message);
    await delivery.send({ ...message });
    active = randomUUID();
    await expect(delivery.send(message)).rejects.toMatchObject({ retryable: false });
    expect(keys).toEqual([id, id]);
  });

  it('makes one attempt on ambiguous failure, honors cooldown and rotates on reissue', async () => {
    let now = Date.now();
    const codes = ['123456', '234567'];
    const otp = new InMemoryEmailOtp({ now: () => now, generateCode: () => codes.shift()! });
    const ids: string[] = [];
    const delivery = new BrevoOtpDelivery({
      ...credentials, canDeliver: current,
      fetchImpl: async (_, init) => {
        ids.push(JSON.parse(String(init?.body)).headers.idempotencyKey);
        throw Error('private provider body');
      },
    });
    const flow = new RequestEmailOtp(otp, delivery);
    const user = 'test@example.test';
    expect(await flow.request(user)).toEqual({ sent: false, reason: 'DELIVERY_FAILED' });
    expect(await flow.request(user)).toMatchObject({ reason: 'RESEND_COOLDOWN' });
    expect(ids).toHaveLength(1);
    now += 60_000;
    await flow.request(user);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it('fails closed outside the explicit demo even without NODE_ENV', () => {
    const fake = vi.fn(() => new FakeOtpMailbox());
    for (const NODE_ENV of [undefined, 'development', 'test', 'staging', 'production']) {
      expect(() => resolveOtpDelivery({ NODE_ENV }, fake, current)).toThrow('BREVO_API_KEY');
      expect(() => resolveOtpDelivery({ NODE_ENV, BREVO_API_KEY: 'fixture' }, fake, current))
        .toThrow('BREVO_SENDER_EMAIL');
    }
    const demo = { IDENTITY_DEMO_MODE: '1', CIRCLEUP_LOCAL: '1' };
    expect(() => resolveOtpDelivery({ ...demo, NODE_ENV: 'production' }, fake, current)).toThrow();
    expect(() => resolveOtpDelivery({ CIRCLEUP_LOCAL: '1' }, fake, current)).toThrow();
    expect(fake).not.toHaveBeenCalled();
    expect(resolveOtpDelivery({ ...demo, BREVO_API_KEY: 'fixture' }, fake, current))
      .toBeInstanceOf(FakeOtpMailbox);
    expect(resolveOtpDelivery({
      BREVO_API_KEY: 'fixture', BREVO_SENDER_EMAIL: credentials.senderEmail,
    }, fake, current)).toBeInstanceOf(BrevoOtpDelivery);
  });

  it('refuses non-local bootstrap before opening the database or listener', async () => {
    for (const key of ['NODE_ENV', 'IDENTITY_DEMO_MODE', 'CIRCLEUP_LOCAL', 'BREVO_API_KEY', 'IDENTITY_GRPC_BIND_ADDRESS']) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv('IDENTITY_OTP_SECRET', 'ab'.repeat(32));
    vi.stubEnv('IDENTITY_WEB_ORIGIN', 'https://member.example.test');
    vi.stubEnv('IDENTITY_ADMIN_WEB_ORIGIN', 'https://admin.example.test');
    vi.stubEnv('IDENTITY_GRPC_TLS_DIR', 'fixture');
    vi.stubEnv('IDENTITY_GROUPS_CERT_FINGERPRINT', 'fixture');
    const pool = { query: vi.fn() };
    await expect(startIdentity(pool as unknown as Pool)).rejects.toThrow('BREVO_API_KEY');
    vi.stubEnv('BREVO_API_KEY', credentials.apiKey);
    vi.stubEnv('BREVO_SENDER_EMAIL', credentials.senderEmail);
    await expect(startIdentity(pool as unknown as Pool)).rejects.toThrow('IDENTITY_GRPC_BIND_ADDRESS');
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('rechecks expiry after the active challenge lookup', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const fetchImpl = vi.fn();
    try {
      const delivery = new BrevoOtpDelivery({
        ...credentials, fetchImpl,
        canDeliver: async () => {
          clock.mockReturnValue(now + 1000);
          return true;
        },
      });
      await expect(delivery.send({
        deliveryId: randomUUID(), recipient: 'test@example.test', code: '654321', expiresAt: now + 1000,
      })).rejects.toMatchObject({ retryable: false });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps demo RPC on loopback and requires a private interface outside it', () => {
    expect(identityGrpcHost({ CIRCLEUP_LOCAL: '1', IDENTITY_DEMO_MODE: '1' })).toBe('127.0.0.1');
    for (const address of [undefined, '0.0.0.0', '::', '127.0.0.1', '8.8.8.8', 'localhost', '10.0.0.1:9101']) {
      expect(() => identityGrpcHost({ IDENTITY_GRPC_BIND_ADDRESS: address })).toThrow();
    }
    expect(identityGrpcHost({ IDENTITY_GRPC_BIND_ADDRESS: '10.1.2.3' })).toBe('10.1.2.3');
    expect(identityGrpcHost({ IDENTITY_GRPC_BIND_ADDRESS: 'fd00::1' })).toBe('[fd00::1]');
  });
});
