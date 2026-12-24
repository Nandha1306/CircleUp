import { decodeJwt, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { groupInvalidation } from '../packages/events/group.js';
import { liveKit, liveKitConfig } from '../services/calls/src/livekit.js';
import { policyValues } from '../services/calls/src/policies.js';

const secret = 'synthetic-test-secret-'.padEnd(43, 'x');
const env = {
  LIVEKIT_API_URL: 'http://127.0.0.1:7880',
  LIVEKIT_API_KEY: 'APItest',
  LIVEKIT_API_SECRET: secret,
  CALLS_SIGNALING_URL: 'wss://calls.example.test',
};

describe('Calls configuration and tokens', () => {
  it('issues a short, narrow join token within the contract limit', async () => {
    const userId = randomUUID();
    const room = randomUUID();
    const grant = await liveKit(liveKitConfig(env)).grant(userId, room);
    const { payload } = await jwtVerify(grant.token, new TextEncoder().encode(secret), {
      issuer: 'APItest',
    });

    expect(grant.token.length).toBeLessThanOrEqual(512);
    expect(grant.signalingUrl).toBe(env.CALLS_SIGNALING_URL);
    expect(payload.sub).toBe(userId);
    expect(payload.exp! - payload.nbf!).toBe(60);
    // Exact equality proves that no admin or create permission is present.
    expect(decodeJwt(grant.token).video).toEqual({
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
  });

  it('rejects missing, weak or plaintext settings', () => {
    expect(() => liveKitConfig({})).toThrow('required');
    expect(() => liveKitConfig({ ...env, LIVEKIT_API_SECRET: 'short' })).toThrow('32');

    const plain = { ...env, CALLS_SIGNALING_URL: 'ws://127.0.0.1:7880' };
    expect(() => liveKitConfig(plain)).toThrow('wss');
    expect(() => liveKitConfig({ ...plain, CIRCLEUP_LOCAL: '1', NODE_ENV: 'production' })).toThrow('wss');
    expect(liveKitConfig({ ...plain, CIRCLEUP_LOCAL: '1' }).signalingUrl).toBe(plain.CALLS_SIGNALING_URL);
  });

  it('accepts only bounded policy values', () => {
    const good = { enabled: true, callMaxParticipants: 100, callMaxSeconds: 86400 };
    expect(policyValues(good)).toEqual(good);

    for (const bad of [
      { ...good, enabled: 'yes' },
      { ...good, callMaxParticipants: 0 },
      { ...good, callMaxParticipants: 101 },
      { ...good, callMaxSeconds: 0 },
      { ...good, callMaxSeconds: 86401 },
      { ...good, callMaxSeconds: 1.5 },
      { ...good, extra: 1 },
      { enabled: true },
      null,
    ]) {
      expect(() => policyValues(bad)).toThrow('INVALID_POLICY');
    }
  });

  it('turns call events into snapshot invalidations only from the calls producer', () => {
    const groupId = randomUUID();
    const event = {
      id: randomUUID(),
      type: 'call.ringing',
      version: 1,
      source: 'calls',
      occurredAt: new Date().toISOString(),
      subject: groupId,
      requestId: 'r1',
      data: { groupId, callId: randomUUID() },
    };

    expect(groupInvalidation(event).kind).toBe('snapshot.changed');
    expect(groupInvalidation({ ...event, type: 'call.changed' }).kind).toBe('snapshot.changed');
    expect(groupInvalidation({ ...event, type: 'call.ended' }).kind).toBe('snapshot.changed');
    expect(() => groupInvalidation({ ...event, source: 'groups' })).toThrow();
  });
});
