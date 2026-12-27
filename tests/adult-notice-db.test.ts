import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMobileApi } from '../apps/mobile/features/auth/api';
import { AdultNoticeConsumer, receiveBecameAdult } from '../services/notifications/src/adult-notice';
import { closePool, getPool } from '../services/notifications/src/db';
import { eraseMember } from '../services/notifications/src/erasure';
import { listNotifications } from '../services/notifications/src/repositories/notification.repository';

const valkeyUrl = process.env.ACTIVITY_TEST_VALKEY_URL;

describe.skipIf(!process.env.CU059_TEST_URL)('You are now 18 notice PostgreSQL', () => {
  const schema = 'adult_' + randomUUID().replaceAll('-', '');
  const original = process.env.DATABASE_URL;

  /** Build one valid event for a new member. */
  function envelope() {
    const userId = randomUUID();
    return {
      id: randomUUID(), type: 'member.became_adult', version: 1, source: 'identity',
      occurredAt: new Date().toISOString(), subject: userId, requestId: randomUUID(),
      data: { userId },
    };
  }

  const inbox = async (userId: string) => (await listNotifications(userId)).items;

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/notifications/migrations').sort()) {
      await getPool().query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
    }
  });

  afterAll(async () => {
    try {
      await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await closePool();
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });

  it('adds one row without a circle, even when the event arrives twice', async () => {
    const event = envelope();
    expect(await receiveBecameAdult(event)).toBe(1);
    expect(await receiveBecameAdult(event)).toBe(0);

    const items = await inbox(event.data.userId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'member.became_adult',
      title: 'You are now 18. Parent links no longer give access to your circles.',
      read: false,
    });
    expect(items[0]).not.toHaveProperty('groupId');
  });

  it('reaches a member who muted circles, and is erased with the member', async () => {
    const event = envelope();
    const { userId } = event.data;
    await getPool().query(
      'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)', [userId, [randomUUID()]]);
    expect(await receiveBecameAdult(event)).toBe(1);
    await eraseMember(getPool(), userId);
    expect(await inbox(userId)).toEqual([]);
  });

  it('is accepted by the phone app', async () => {
    const event = envelope();
    await receiveBecameAdult(event);
    const items = await inbox(event.data.userId);
    const api = createMobileApi('https://example.invalid/v1', async () => Response.json({ items }));
    expect((await api.notices('sample')).items).toEqual(items);
  });

  it('ignores other Identity events and refuses a broken one', async () => {
    const event = envelope();
    for (const other of [null, { type: 'account.revoked' }, { type: 'otp.requested' }]) {
      expect(await receiveBecameAdult(other)).toBe(0);
    }
    for (const broken of [
      { ...event, source: 'groups' },
      { ...event, subject: randomUUID() },
      { ...event, data: { ...event.data, dateOfBirth: '2008-03-10' } },
    ]) {
      await expect(receiveBecameAdult(broken)).rejects.toThrow('INVALID_EVENT');
    }
    expect(await inbox(event.data.userId)).toEqual([]);
  });

  it.skipIf(!valkeyUrl)('keeps one row when the stream redelivers, and retries after a database failure', async () => {
    vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
    const streamName = 'test.adult.' + randomUUID();
    const raw = new Redis(valkeyUrl!);
    const consumer = new AdultNoticeConsumer(valkeyUrl!, 0, streamName);
    const event = envelope();
    const late = envelope();
    const send = (value: unknown) => raw.xadd(streamName, '*', 'event', JSON.stringify(value));
    const pending = async () =>
      (await raw.xpending(streamName, 'notifications-adult-v1') as [number])[0];

    try {
      await send({ type: 'account.revoked' });
      await send(event);
      await send(event);
      expect(await consumer.tick()).toBe(1);
      expect(await pending()).toBe(0);
      expect(await inbox(event.data.userId)).toHaveLength(1);

      await send(late);
      await getPool().query('ALTER TABLE notifications RENAME TO notifications_away');
      try {
        await expect(consumer.tick()).rejects.toThrow('pending retry');
      } finally {
        await getPool().query('ALTER TABLE notifications_away RENAME TO notifications');
      }
      expect(await pending()).toBe(1);
      expect(await consumer.tick()).toBe(1);
      expect(await pending()).toBe(0);
    } finally {
      await raw.del(streamName);
      consumer.close();
      raw.disconnect();
      vi.unstubAllEnvs();
    }
  });
});
