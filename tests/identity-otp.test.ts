// Fake time and deterministic digits exercise lifecycle boundaries without waiting or sending email.
import { describe, expect, it } from 'vitest';
import { DEVELOPMENT_OTP_SETTINGS, InMemoryEmailOtp } from '../services/identity/src/otp.js';

function setup() {
  let time = 1_000_000;
  const codes = ['012345', '654321', '234567'];
  const otp = new InMemoryEmailOtp({ now: () => time, generateCode: () => codes.shift()! });
  return { otp, advance: (ms: number) => { time += ms; } };
}

describe('local email OTP lifecycle', () => {
  it('issues a six-digit code with leading zeroes and consumes it once', () => {
    const { otp } = setup();
    expect(otp.issue('ana@example.org')).toEqual({ issued: true, deliveryId: expect.any(String), code: '012345', expiresAt: 1_300_000 });
    expect(otp.verify('ana@example.org', '012345')).toEqual({ verified: true });
    expect(otp.verify('ana@example.org', '012345')).toEqual({ verified: false, reason: 'CONSUMED' });
  });

  it('allows a correct code after fewer than five incorrect attempts', () => {
    const { otp } = setup();
    otp.issue('ana@example.org');
    for (let attempt = 0; attempt < 4; attempt++) {
      expect(otp.verify('ana@example.org', '111111')).toEqual({ verified: false, reason: 'INVALID_CODE' });
    }
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('locks on the fifth failed attempt, including malformed input', () => {
    const { otp } = setup();
    otp.issue('ana@example.org');
    for (let attempt = 0; attempt < 5; attempt++) otp.verify('ana@example.org', 'bad');
    expect(otp.verify('ana@example.org', '012345')).toEqual({ verified: false, reason: 'ATTEMPTS_EXHAUSTED' });
  });

  it.each([300_000, 300_001])('rejects at or beyond expiry (%i ms)', (elapsed) => {
    const { otp, advance } = setup();
    otp.issue('ana@example.org');
    advance(elapsed);
    expect(otp.verify('ana@example.org', '012345')).toEqual({ verified: false, reason: 'EXPIRED' });
  });

  it('accepts immediately before expiry', () => {
    const { otp, advance } = setup();
    otp.issue('ana@example.org');
    advance(299_999);
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('enforces cooldown without invalidating the existing code', () => {
    const { otp, advance } = setup();
    otp.issue('ana@example.org');
    advance(59_999);
    expect(otp.issue('ana@example.org')).toEqual({ issued: false, reason: 'RESEND_COOLDOWN', retryAfterMs: 1 });
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('replaces the previous code exactly at cooldown and resets attempts', () => {
    const { otp, advance } = setup();
    otp.issue('ana@example.org');
    for (let attempt = 0; attempt < 5; attempt++) otp.verify('ana@example.org', '111111');
    advance(60_000);
    expect(otp.issue('ana@example.org')).toMatchObject({ issued: true, code: '654321' });
    expect(otp.verify('ana@example.org', '012345').verified).toBe(false);
    expect(otp.verify('ana@example.org', '654321').verified).toBe(true);
  });

  it('isolates recipients and rejects absent challenges', () => {
    const { otp } = setup();
    otp.issue('ana@example.org');
    otp.issue('ben@example.org');
    expect(otp.verify('ben@example.org', '012345').verified).toBe(false);
    expect(otp.verify('nobody@example.org', '012345')).toEqual({ verified: false, reason: 'INVALID_CODE' });
    expect(otp.verify('ben@example.org', '654321').verified).toBe(true);
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('trims email whitespace consistently', () => {
    const { otp } = setup();
    otp.issue(' ana@example.org ');
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('uses configured settings', () => {
    let time = 0;
    const otp = new InMemoryEmailOtp({ now: () => time, generateCode: () => '000000',
      settings: { lifetimeMs: 1000, maxAttempts: 1, resendCooldownMs: 0 } });
    otp.issue('ana@example.org');
    time = 1000;
    expect(otp.verify('ana@example.org', '000000').verified).toBe(false);
  });

  it('uses the real generator by default and produces a verifiable code', () => {
    const otp = new InMemoryEmailOtp();
    const result = otp.issue('ana@example.org');
    expect(result.issued).toBe(true);
    if (!result.issued) throw new Error('Expected issuance');
    expect(result.code).toMatch(/^\d{6}$/);
    expect(otp.verify('ana@example.org', result.code).verified).toBe(true);
  });

  it('bounds repeated identical replacement digits and preserves the previous challenge on failure', () => {
    let time = 0;
    const otp = new InMemoryEmailOtp({ now: () => time, generateCode: () => '012345' });
    otp.issue('ana@example.org');
    time = 60_000;
    expect(() => otp.issue('ana@example.org')).toThrow('previous code');
    expect(otp.verify('ana@example.org', '012345').verified).toBe(true);
  });

  it('skips an identical replacement and accepts the next generated code', () => {
    let time = 0;
    const codes = ['012345', '012345', '654321'];
    const otp = new InMemoryEmailOtp({ now: () => time, generateCode: () => codes.shift()! });
    otp.issue('ana@example.org');
    time = 60_000;
    expect(otp.issue('ana@example.org')).toMatchObject({ issued: true, code: '654321' });
  });

  it.each([
    { lifetimeMs: 0 }, { maxAttempts: 0 }, { maxAttempts: 1.5 },
    { resendCooldownMs: -1 }, { lifetimeMs: Infinity },
  ])('rejects invalid settings %j', (change) => {
    expect(() => new InMemoryEmailOtp({ settings: { ...DEVELOPMENT_OTP_SETTINGS, ...change } })).toThrow('settings');
  });

  it('rejects broken clock, email and generator dependencies', () => {
    expect(() => new InMemoryEmailOtp({ now: () => NaN }).issue('ana@example.org')).toThrow('clock');
    expect(() => new InMemoryEmailOtp().issue(' ')).toThrow('email');
    expect(() => new InMemoryEmailOtp({ generateCode: () => '12345' }).issue('ana@example.org')).toThrow('generator');
  });
});
