import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, closePool } from '../services/notifications/src/db.js';
import { callPushDeadline, receiveCallPush, sendCallPushes } from '../services/notifications/src/call-push.js';
import { PhonePush } from '../services/notifications/src/phone-push.js';
import { isFreshCallNotification } from '../apps/mobile/features/notifications/call-notification.js';

function event() {
  return { id: randomUUID(), type: 'call.ringing', version: 1, source: 'calls', occurredAt: new Date().toISOString(),
    subject: randomUUID(), requestId: randomUUID(), data: { groupId: randomUUID(), callId: '', callerId: randomUUID() } };
}
function ringing() { const e = event(); e.data.callId = e.subject; return e; }

describe('call message freshness and privacy', () => {
  it('accepts fresh events but never rings legacy, old or future events', () => {
    const e = ringing();
    expect(callPushDeadline(e)).toBeGreaterThan(Date.now());
    expect(callPushDeadline({ ...e, data: { groupId: e.data.groupId, callId: e.data.callId } })).toBeUndefined();
    expect(callPushDeadline({ ...e, occurredAt: new Date(Date.now() - 61_000).toISOString() })).toBeUndefined();
    expect(callPushDeadline({ ...e, occurredAt: new Date(Date.now() + 10_000).toISOString() })).toBeUndefined();
  });
  it('only fresh call taps ask the existing authenticated ringer to reload', () => {
    expect(isFreshCallNotification({ kind: 'call', expiresAt: String(Date.now() + 30_000) })).toBe(true);
    for (const value of [null, {}, { kind: 'inbox' }, { kind: 'call', expiresAt: 'bad' },
      { kind: 'call', expiresAt: String(Date.now() - 1) }, { kind: 'call', expiresAt: String(Date.now() + 61_000) }]) {
      expect(isFreshCallNotification(value)).toBe(false);
    }
  });
  it('uses high priority, a bounded TTL and generic call-only data with a fake Firebase endpoint', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const payloads: Record<string, unknown>[] = [];
    const fake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('oauth2.googleapis.com')) return Response.json({ access_token: 'synthetic', expires_in: 3600 });
      payloads.push(JSON.parse(String(init?.body))); return Response.json({ name: 'synthetic-call' });
    });
    const sender = new PhonePush({ project_id: 'synthetic-circleup', client_email: 'test@synthetic-circleup.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, fake as typeof fetch);
    expect(await sender.notifyCall('synthetic-device', Date.now() + 30_000)).toBe('sent');
    expect(payloads[0]).toMatchObject({ message: { data: { kind: 'call' }, android: { priority: 'high', notification: { channel_id: 'circleup-calls' } } } });
    expect(JSON.stringify(payloads)).not.toMatch(/groupId|callerId|calleeId|callId|latitude|longitude/);
    expect(await sender.notifyCall('synthetic-device', Date.now() - 1)).toBe('expired');
    expect(payloads).toHaveLength(1);
  });
});

const url = process.env.PHONE_PUSH_TEST_URL;
const schema = 'calls_' + randomUUID().replaceAll('-', '');
describe.skipIf(!url)('call push delivery on disposable PostgreSQL', () => {
  beforeAll(async () => {
    if (!/^\/pavi_phone_push_test_[a-z0-9_]+$/.test(new URL(url!).pathname)) throw Error('Disposable database required');
    const isolated = new URL(url!); isolated.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', isolated.href);
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const file of ['001_notification_foundation.sql', '008_phone_push.sql', '010_call_push.sql']) {
      await getPool().query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
    }
  });
  beforeEach(async () => {
    await getPool().query('DELETE FROM call_push_deliveries; DELETE FROM call_push_events; DELETE FROM notification_devices; DELETE FROM notification_preferences');
  });
  afterAll(async () => { await getPool().query('DROP SCHEMA ' + schema + ' CASCADE'); await closePool(); vi.unstubAllEnvs(); });

  async function fixture() {
    const e = ringing(); const users = [e.data.callerId, randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const devices: string[] = [];
    for (const user of users) {
      const id = randomUUID(); devices.push(id);
      await getPool().query("INSERT INTO notification_devices(device_id,user_id,platform,token) VALUES($1,$2,'android',$3)",
        [id, user, 'synthetic-device-' + id]);
    }
    return { e, users, devices, members: vi.fn(async () => users) };
  }
  const sent = () => ({ notifyCall: vi.fn(async () => 'sent' as const) });

  it('excludes caller, blocked, muted and push-disabled members', async () => {
    const f = await fixture();
    await getPool().query('INSERT INTO notification_preferences(user_id,push_enabled,muted_group_ids) VALUES($1,false,$3),($2,true,$4)',
      [f.users[2], f.users[3], [], [f.e.data.groupId]]);
    const members = vi.fn(async () => f.users.slice(0, 4)); // Fifth person blocked the caller in Groups.
    expect(await receiveCallPush(f.e, members)).toBe(1);
    const sender = sent(); expect(await sendCallPushes(sender, members)).toBe(1);
    expect(sender.notifyCall).toHaveBeenCalledTimes(1);
  });
  it('targets only the callee for a one-to-one call', async () => {
    const f = await fixture();
    expect(await receiveCallPush({ ...f.e, data: { ...f.e.data, calleeId: f.users[1] } }, f.members)).toBe(1);
    const rows = await getPool().query('SELECT user_id FROM call_push_deliveries');
    expect(rows.rows.map(r => r.user_id)).toEqual([f.users[1]]);
  });
  it('deduplicates the event and logical call across retries and fresh sender instances', async () => {
    const f = await fixture();
    expect(await receiveCallPush(f.e, f.members)).toBe(4);
    expect(await receiveCallPush(f.e, f.members)).toBe(0);
    expect(await receiveCallPush({ ...f.e, id: randomUUID() }, f.members)).toBe(0);
    const sender = sent();
    for (let i = 0; i < 4; i++) expect(await sendCallPushes(sender, f.members)).toBe(1);
    const restarted = sent(); expect(await sendCallPushes(restarted, f.members)).toBe(0);
    expect(restarted.notifyCall).not.toHaveBeenCalled();
  });
  it('suppresses stale events and ended calls, including end-before-ring replay', async () => {
    const f = await fixture();
    expect(await receiveCallPush({ ...f.e, occurredAt: new Date(Date.now() - 61_000).toISOString() }, f.members)).toBe(0);
    await receiveCallPush({ ...f.e, id: randomUUID(), type: 'call.ended', data: { groupId: f.e.data.groupId, callId: f.e.data.callId } }, f.members);
    expect(await receiveCallPush(f.e, f.members)).toBe(0);
    expect(await sendCallPushes(sent(), f.members)).toBe(0);
  });
  it('rechecks caller membership and suppresses pending work after removal', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    const sender = sent(); expect(await sendCallPushes(sender, async () => f.users.slice(1))).toBe(0);
    expect(sender.notifyCall).not.toHaveBeenCalled();
  });
  it('rechecks preferences and suppresses consent withdrawal before sending', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await getPool().query('INSERT INTO notification_preferences(user_id,push_enabled) SELECT unnest($1::uuid[]),false', [f.users]);
    const sender = sent(); expect(await sendCallPushes(sender, f.members)).toBe(0);
    expect(sender.notifyCall).not.toHaveBeenCalled();
  });
  it('keeps service failures pending and sends successfully after recovery', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await expect(sendCallPushes({ notifyCall: async () => 'retry' }, f.members)).rejects.toThrow('Call push pending retry');
    expect((await getPool().query("SELECT count(*)::int AS n FROM call_push_deliveries WHERE state='sent'")).rows[0].n).toBe(0);
    expect(await sendCallPushes(sent(), f.members)).toBe(1);
  });
  it('keeps dependency outages retryable without marking a device sent', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await expect(sendCallPushes(sent(), async () => { throw Error('Synthetic Groups outage'); })).rejects.toThrow('Call push pending retry');
    expect(await sendCallPushes(sent(), f.members)).toBe(1);
  });
  it('expires queued deliveries before attempting Firebase', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await getPool().query("UPDATE call_push_events SET expires_at=now()-interval '1 second'");
    const sender = sent(); expect(await sendCallPushes(sender, f.members)).toBe(0);
    expect(sender.notifyCall).not.toHaveBeenCalled();
  });
});
