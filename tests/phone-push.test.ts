import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { phonePush, PhonePush, phonePushFailure } from '../services/notifications/src/phone-push';

describe('phone push configuration and privacy', () => {
  it('stays disabled without both the opt-in and credential path', () => {
    expect(phonePush({})).toBeUndefined();
    expect(phonePush({ PHONE_PUSH_ENABLED: '1' })).toBeUndefined();
    expect(phonePush({ FIREBASE_SERVICE_ACCOUNT_FILE: 'not-read-without-opt-in' })).toBeUndefined();
  });
  it('sends only generic content and caches its OAuth credential', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const bodies: Record<string, unknown>[] = [];
    const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('oauth2.googleapis.com')) {
        return Response.json({ access_token: 'synthetic-oauth-token', expires_in: 3600 });
      }
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ name: 'synthetic-message' });
    });
    const sender = new PhonePush({
      project_id: 'synthetic-circleup', client_email: 'sender@synthetic-circleup.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    }, send as typeof fetch);
    expect(await sender.notify('synthetic-device-token')).toBe('sent');
    expect(await sender.notify('synthetic-device-token')).toBe('sent');
    expect(send).toHaveBeenCalledTimes(3);
    expect(bodies[0]).toMatchObject({ message: {
      notification: { title: 'CircleUp', body: 'Open CircleUp to check your inbox.' },
      data: { kind: 'inbox' },
    } });
    expect(JSON.stringify(bodies)).not.toMatch(/groupId|latitude|longitude|inviteId|memberId/);
  });
});


describe('F6 rejected-device isolation', () => {
  it('keeps ambiguous invalid tokens without retrying other devices', () => {
    expect(phonePushFailure(400, [{ errorCode: 'INVALID_ARGUMENT' }])).toBe('rejected');
    expect(phonePushFailure(403, [{ errorCode: 'SENDER_ID_MISMATCH' }])).toBe('rejected');
    expect(phonePushFailure(404, [{ errorCode: 'UNREGISTERED' }])).toBe('gone');
    expect(phonePushFailure(400, [{ errorCode: 'UNREGISTERED' }])).toBe('retry');
  });
  it('retries service authorization, throttling and outages', () => {
    for (const status of [401, 403, 429, 500, 503]) {
      expect(phonePushFailure(status, [])).toBe('retry');
    }
    expect(phonePushFailure(503, [{ errorCode: 'UNREGISTERED' }])).toBe('retry');
  });
});
