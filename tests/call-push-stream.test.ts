import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CallPushConsumer, sendCallPushes } from '../services/notifications/src/call-push.js';
import { getPool, closePool } from '../services/notifications/src/db.js';

const database = process.env.PHONE_PUSH_TEST_URL;
const broker = process.env.CALL_PUSH_TEST_VALKEY_URL;
describe.skipIf(!database || !broker)('actual Calls stream and durable device delivery', () => {
  const schema = 'stream_' + randomUUID().replaceAll('-', '');
  let redis: Redis;
  let consumer: CallPushConsumer;
  let ownsStream = false;
  const caller = randomUUID(), recipient = randomUUID(), groupId = randomUUID(), callId = randomUUID();
  let failMembership = true;
  beforeAll(async () => {
    if (!/^\/pavi_phone_push_test_[a-z0-9_]+$/.test(new URL(database!).pathname)) throw Error('Disposable database required');
    if (!['localhost', '127.0.0.1'].includes(new URL(broker!).hostname) || new URL(broker!).pathname !== '/15') throw Error('Isolated broker fixture required');
    const url = new URL(database!); url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href); vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const file of ['001_notification_foundation.sql', '008_phone_push.sql', '010_call_push.sql']) {
      await getPool().query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
    }
    redis = new Redis(broker!);
    if (await redis.exists('calls.events', 'calls.events.dead-letter')) throw Error('Preserve pre-existing broker streams');
    ownsStream = true;
    await getPool().query("INSERT INTO notification_devices(device_id,user_id,platform,token) VALUES($1,$2,'android',$3)",
      [randomUUID(), recipient, 'synthetic-token-stream-test']);
    consumer = new CallPushConsumer(broker!, async () => {
      if (failMembership) throw Error('Synthetic dependency outage');
      return [caller, recipient];
    });
  });
  afterAll(async () => {
    consumer?.close();
    // This test refuses a pre-existing stream and owns this disposable fixture.
    if (redis && ownsStream) await redis.del('calls.events', 'calls.events.dead-letter');
    if (redis) await redis.quit();
    await getPool().query('DROP SCHEMA ' + schema + ' CASCADE'); await closePool(); vi.unstubAllEnvs();
  });
  it('retains failed entries, reclaims them, commits receipts before ACK and survives replay', async () => {
    const event = { id: randomUUID(), source: 'calls', type: 'call.ringing', version: 1,
      occurredAt: new Date().toISOString(), subject: callId, requestId: randomUUID(), data: { groupId, callId, callerId: caller } };
    await redis.xadd('calls.events', '*', 'event', JSON.stringify(event));
    await expect(consumer.tick()).rejects.toThrow('Call push stream pending retry');
    const pending = await redis.xpending('calls.events', 'notifications-call-push-v1') as [number, ...unknown[]];
    expect(pending[0]).toBe(1);
    failMembership = false;
    // Make only this consumer's pending fixture eligible for immediate reclaim.
    const entries = await redis.xpending('calls.events', 'notifications-call-push-v1', '-', '+', 10) as [string, ...unknown[]][];
    await redis.xclaim('calls.events', 'notifications-call-push-v1', 'synthetic-idle-owner', 0, entries[0][0], 'IDLE', 6000);
    expect(await consumer.tick()).toBe(1);
    expect((await redis.xpending('calls.events', 'notifications-call-push-v1') as [number])[0]).toBe(0);
    const sender = { notifyCall: vi.fn(async () => 'sent' as const) };
    expect(await sendCallPushes(sender, async () => [caller, recipient])).toBe(1);
    await redis.xadd('calls.events', '*', 'event', JSON.stringify(event));
    expect(await consumer.tick()).toBe(0);
    expect(await sendCallPushes(sender, async () => [caller, recipient])).toBe(0);
    expect(sender.notifyCall).toHaveBeenCalledTimes(1);
  });

  it('dead-letters invalid JSON and schema events before acknowledging them', async () => {
    await redis.xadd('calls.events', '*', 'event', '{not-json');
    await redis.xadd('calls.events', '*', 'event', JSON.stringify({ type: 'call.ringing' }));
    expect(await consumer.tick()).toBe(0);
    expect(await redis.xlen('calls.events.dead-letter')).toBe(2);
    expect((await redis.xpending('calls.events', 'notifications-call-push-v1') as [number])[0]).toBe(0);
  });
});
