import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, closePool } from '../services/notifications/src/db.js';
import { callPushDeadline, pruneCallPushes, receiveCallPush, sendCallPushes, sendMissedCalls } from '../services/notifications/src/call-push.js';
import { eraseMember } from '../services/notifications/src/erasure.js';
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
    expect(callPushDeadline({ ...e, occurredAt: new Date(Date.now() - 56_000).toISOString() })).toBeUndefined();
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
    expect(payloads[0]).toMatchObject({ message: { data: { kind: 'call' }, android: { priority: 'high', notification: { channel_id: 'circleup-ringing' } } } });
    expect(JSON.stringify(payloads)).not.toMatch(/groupId|callerId|calleeId|callId|latitude|longitude/);
    expect(await sender.notifyCall('synthetic-device', Date.now() - 1)).toBe('expired');
    expect(await sender.notifyCall('synthetic-device', Date.now() + 4000)).toBe('expired');
    expect(payloads).toHaveLength(1);

    // "Missed call" must take the place of the ringing notice and must not ring again.
    expect(await sender.notifyMissedCall('synthetic-device')).toBe('sent');
    type Sent = { message: { data: Record<string, string>; android: { notification: Record<string, string> } } };
    const android = (payload: unknown) => (payload as Sent).message.android.notification;
    expect(payloads[1]).toMatchObject({ message: { notification: { title: 'Missed call' }, data: { kind: 'call-missed' } } });
    expect(android(payloads[0]).tag).toBe('circleup-call');
    expect(android(payloads[1]).tag).toBe('circleup-call');
    // An open app reads the name from the data instead.
    expect((payloads as Sent[]).map(sent => sent.message.data.tag)).toEqual(['circleup-call', 'circleup-call']);
    expect(android(payloads[1]).channel_id).toBe('circleup-inbox');
    expect(JSON.stringify(payloads[1])).not.toMatch(/groupId|callerId|calleeId|callId|latitude|longitude/);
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
    for (const file of ['001_notification_foundation.sql', '002_delivery.sql', '008_phone_push.sql',
      '009_parent_notification_locks.sql', '010_call_push.sql']) {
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
    expect(await sendCallPushes(sender, f.members)).toBe(4);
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
  const ended = (e: ReturnType<typeof ringing>, answeredIds?: string[]) => ({
    ...e, id: randomUUID(), type: 'call.ended',
    data: { groupId: e.data.groupId, callId: e.data.callId, ...(answeredIds ? { answeredIds } : {}) },
  });
  const missed = () => ({ notifyMissedCall: vi.fn(async () => 'sent' as const) });

  it('tells only the people who were rung and did not answer, once', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    await sendCallPushes(sent(), f.members);

    // The call still rings, so nobody has missed it yet.
    expect(await sendMissedCalls(missed())).toBe(0);

    await receiveCallPush(ended(f.e, [f.users[0], f.users[1]]), f.members);
    const sender = missed();
    expect(await sendMissedCalls(sender)).toBe(3);
    const tokens = sender.notifyMissedCall.mock.calls.map(call => (call as unknown[])[0]);
    expect(new Set(tokens)).toEqual(new Set(f.devices.slice(2).map(id => 'synthetic-device-' + id)));

    // The same event again, or another worker, changes nothing.
    await receiveCallPush(ended(f.e, [f.users[0], f.users[1]]), f.members);
    expect(await sendMissedCalls(missed())).toBe(0);
  });
  it('tells nobody without the list of answers, without a ring, or after they turned notices off', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    await sendCallPushes(sent(), f.members);
    await receiveCallPush(ended(f.e), f.members);
    expect(await sendMissedCalls(missed())).toBe(0);

    const neverRang = ringing();
    await receiveCallPush(neverRang, f.members);
    await receiveCallPush(ended(neverRang, []), f.members);
    await sendCallPushes(sent(), f.members);
    expect(await sendMissedCalls(missed())).toBe(0);

    const quiet = ringing();
    await receiveCallPush(quiet, f.members);
    await sendCallPushes(sent(), f.members);
    await getPool().query('INSERT INTO notification_preferences(user_id,push_enabled) SELECT unnest($1::uuid[]),false', [f.users]);
    await receiveCallPush(ended(quiet, []), f.members);
    expect(await sendMissedCalls(missed())).toBe(0);
  });
  it('waits while a newer call rings on the same phone, and tries again after an outage', async () => {
    const f = await fixture();
    const members = async () => [f.e.data.callerId, f.users[1]];
    await receiveCallPush(f.e, members);
    await sendCallPushes(sent(), members);
    const newer = { ...ringing() };
    newer.data = { ...newer.data, callerId: f.e.data.callerId };
    await receiveCallPush(newer, members);
    await sendCallPushes(sent(), members);

    await receiveCallPush(ended(f.e, []), members);
    expect(await sendMissedCalls(missed())).toBe(0);

    await receiveCallPush(ended(newer, [f.users[1]]), members);
    await expect(sendMissedCalls({ notifyMissedCall: async () => { throw Error('Synthetic outage'); } }))
      .rejects.toThrow('Missed call push pending retry');
    expect(await sendMissedCalls(missed())).toBe(1);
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
    expect(await sendCallPushes(sent(), f.members)).toBe(4);
  });
  it('keeps dependency outages retryable without marking a device sent', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await expect(sendCallPushes(sent(), async () => { throw Error('Synthetic Groups outage'); })).rejects.toThrow('Call push pending retry');
    expect(await sendCallPushes(sent(), f.members)).toBe(4);
  });
  it('expires queued deliveries before attempting Firebase', async () => {
    const f = await fixture(); await receiveCallPush(f.e, f.members);
    await getPool().query("UPDATE call_push_events SET expires_at=now()-interval '1 second'");
    const sender = sent(); expect(await sendCallPushes(sender, f.members)).toBe(0);
    expect(sender.notifyCall).not.toHaveBeenCalled();
  });

  it('commits claims before parallel sends and deduplicates eight concurrent events and workers', async () => {
    const f = await fixture();
    const counts = await Promise.all(Array.from({ length: 8 }, () => receiveCallPush(f.e, f.members)));
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(4);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const sender = { notifyCall: vi.fn(async (token: string) => {
      const claim = await getPool().query('SELECT state FROM call_push_deliveries WHERE device_id=$1',
        [token.replace('synthetic-device-', '')]);
      expect(claim.rows).toEqual([{ state: 'sending' }]);
      await gate;
      return 'sent' as const;
    }) };
    const work = Promise.all([sendCallPushes(sender, f.members), sendCallPushes(sender, f.members)]);
    try { await vi.waitFor(() => expect(sender.notifyCall).toHaveBeenCalledTimes(4)); }
    finally { release(); }
    // Two workers may share the phones; what matters is that each phone is claimed and rung once.
    expect((await work).reduce((sum, count) => sum + count, 0)).toBe(4);
    expect(new Set(sender.notifyCall.mock.calls.map(([token]) => token)).size).toBe(4);
    expect(await sendCallPushes(sent(), f.members)).toBe(0);
  });

  it.each(['retry', 'network'])('retries only the failed phone after partial %s failure and retains rejected devices', async failure => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    const failedToken = 'synthetic-device-' + f.devices[1];
    const goneToken = 'synthetic-device-' + f.devices[2];
    const rejectedToken = 'synthetic-device-' + f.devices[3];
    const first = { notifyCall: vi.fn(async (token: string) => {
      if (token === failedToken && failure === 'network') throw Error('Synthetic network failure');
      return token === failedToken ? 'retry' as const : token === goneToken ? 'gone' as const :
        token === rejectedToken ? 'rejected' as const : 'sent' as const;
    }) };
    await expect(sendCallPushes(first, f.members)).rejects.toThrow('Call push pending retry');
    expect(first.notifyCall).toHaveBeenCalledTimes(4);
    const remaining = await getPool().query('SELECT device_id FROM notification_devices');
    expect(remaining.rows.map(row => row.device_id)).not.toContain(f.devices[2]);
    expect(remaining.rows.map(row => row.device_id)).toContain(f.devices[3]);
    const retry = sent();
    expect(await sendCallPushes(retry, f.members)).toBe(1);
    expect(retry.notifyCall).toHaveBeenCalledExactlyOnceWith(failedToken, expect.any(Number));
    expect(await sendCallPushes(retry, f.members)).toBe(0);
  });

  it('does not reset committed claims if recording a successful send fails', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    await getPool().query(`CREATE FUNCTION fail_sent() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.state='sent' THEN RAISE EXCEPTION 'synthetic receipt write failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_sent BEFORE UPDATE ON call_push_deliveries FOR EACH ROW EXECUTE FUNCTION fail_sent()`);
    try {
      const sender = sent();
      await expect(sendCallPushes(sender, f.members)).rejects.toThrow('Call push pending retry');
      expect(sender.notifyCall).toHaveBeenCalledTimes(4);
      expect(await sendCallPushes(sender, f.members)).toBe(0);
      expect(sender.notifyCall).toHaveBeenCalledTimes(4);
    } finally {
      await getPool().query('DROP TRIGGER fail_sent ON call_push_deliveries; DROP FUNCTION fail_sent()');
    }
  });

  it('suppresses a departed direct callee and deliveries with less than five seconds remaining', async () => {
    const f = await fixture();
    expect(await receiveCallPush({ ...f.e, data: { ...f.e.data, calleeId: randomUUID() } }, f.members)).toBe(0);
    const next = ringing();
    await receiveCallPush(next, async () => [next.data.callerId, f.users[1]]);
    await getPool().query("UPDATE call_push_events SET expires_at=now()+interval '4 seconds'");
    const sender = sent();
    expect(await sendCallPushes(sender, f.members)).toBe(0);
    expect(sender.notifyCall).not.toHaveBeenCalled();
  });

  it('cascades erased devices and anonymizes the caller tombstone without allowing replay', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    await eraseMember(getPool(), f.users[1]);
    expect((await getPool().query('SELECT count(*)::int AS n FROM call_push_deliveries WHERE user_id=$1', [f.users[1]])).rows[0].n).toBe(0);
    await eraseMember(getPool(), f.users[0]);
    await eraseMember(getPool(), f.users[0]);
    expect((await getPool().query('SELECT caller_id,ended FROM call_push_events')).rows).toEqual([{ caller_id: null, ended: true }]);
    expect(await receiveCallPush(f.e, f.members)).toBe(0);
    expect(await sendCallPushes(sent(), f.members)).toBe(0);
  });

  it('erases both parent-lock directions and call receipts while retaining unrelated privacy state', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    await getPool().query(
      'INSERT INTO notification_parent_locks(child_id,guardian_id) VALUES($1,$2),($3,$1),($3,$4)',
      [f.users[0], f.users[1], f.users[2], f.users[3]],
    );
    await eraseMember(getPool(), f.users[0]);
    await eraseMember(getPool(), f.users[0]);
    expect((await getPool().query('SELECT child_id,guardian_id FROM notification_parent_locks')).rows)
      .toEqual([{ child_id: f.users[2], guardian_id: f.users[3] }]);
    expect((await getPool().query('SELECT caller_id,ended FROM call_push_events')).rows)
      .toEqual([{ caller_id: null, ended: true }]);
    expect((await getPool().query('SELECT 1 FROM notification_devices WHERE user_id=$1', [f.users[0]])).rowCount).toBe(0);
    expect(await sendCallPushes(sent(), f.members)).toBe(0);
    expect(await receiveCallPush(f.e, f.members)).toBe(0);
  });

  it('prunes only receipts outside the one-day replay window', async () => {
    const f = await fixture();
    await receiveCallPush(f.e, f.members);
    const fresh = ringing();
    await receiveCallPush(fresh, async () => [fresh.data.callerId, f.users[1]]);
    await getPool().query("UPDATE call_push_events SET created_at=now()-interval '2 days' WHERE call_id=$1", [f.e.data.callId]);
    await pruneCallPushes();
    expect((await getPool().query('SELECT call_id FROM call_push_events')).rows).toEqual([{ call_id: fresh.data.callId }]);
    expect((await getPool().query('SELECT call_id FROM call_push_deliveries')).rows).toEqual([{ call_id: fresh.data.callId }]);
  });
});
