import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createMediaPool } from '../services/media/src/database.js';
import { OutboxDispatcher } from '../services/media/src/outbox.js';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Media outbox delivery invariants', () => {
  const pool = createMediaPool(); const ids: string[] = [];
  const insert = async () => {
    const id = randomUUID(); ids.push(id);
    const event = { id, type: 'photo.submitted', version: 1, source: 'media', occurredAt: new Date().toISOString(),
      subject: randomUUID(), requestId: 'outbox-test', data: { groupId: randomUUID(), photoId: randomUUID() } };
    await pool.query('INSERT INTO media.outbox(id,event) VALUES ($1,$2)', [id, event]);
    return event;
  };
  beforeAll(async () => expect((await pool.query('SELECT current_database() AS name')).rows[0].name).toBe('circleup_media'));
  afterAll(async () => { try { await pool.query('DELETE FROM media.outbox WHERE id=ANY($1::uuid[])', [ids]); } finally { await pool.end(); } });

  it('concurrent dispatchers publish each pending row once and skip committed deliveries', async () => {
    const events = await Promise.all(Array.from({ length: 6 }, insert));
    const publish = vi.fn().mockResolvedValue(undefined);
    const publisher = { publish, ready: async () => {} };
    await Promise.all(Array.from({ length: 8 }, () => new OutboxDispatcher(pool, publisher).flush(2, events.map(event => event.id))));
    expect(publish).toHaveBeenCalledTimes(6);
    expect(new Set(publish.mock.calls.map(([event]) => event.id)).size).toBe(6);
    expect(await new OutboxDispatcher(pool, publisher).flush(50, events.map(event => event.id))).toBe(0);
  });

  it('keeps failed deliveries pending and sends the same event ID when retried', async () => {
    const event = await insert();
    const publish = vi.fn().mockRejectedValueOnce(new Error('Valkey unavailable')).mockResolvedValue(undefined);
    const dispatcher = new OutboxDispatcher(pool, { publish, ready: async () => {} });
    await expect(dispatcher.flush(1, [event.id])).rejects.toThrow('Valkey unavailable');
    expect((await pool.query('SELECT published_at FROM media.outbox WHERE id=$1', [event.id])).rows[0].published_at).toBeNull();
    await dispatcher.flush(1, [event.id]);
    expect(publish.mock.calls.map(([value]) => value.id)).toEqual([event.id, event.id]);
    expect((await pool.query('SELECT published_at FROM media.outbox WHERE id=$1', [event.id])).rows[0].published_at).toBeInstanceOf(Date);
  });

  it('retains the stable envelope ID across a lost database commit after transport acceptance', async () => {
    const event = await insert(); const publish = vi.fn().mockResolvedValue(undefined);
    const publisher = { publish, ready: async () => {} };
    const broken = { connect: async () => {
      const client = await pool.connect(); const query = client.query.bind(client);
      return { release: () => client.release(), query: (text: string, values?: unknown[]) => {
        if (text === 'COMMIT') throw new Error('Injected commit failure');
        return query(text, values);
      } };
    } } as unknown as Pool;
    await expect(new OutboxDispatcher(broken, publisher).flush(1, [event.id])).rejects.toThrow('Injected commit failure');
    await new OutboxDispatcher(pool, publisher).flush(1, [event.id]);
    expect(publish.mock.calls.map(([value]) => value.id)).toEqual([event.id, event.id]);
    // Consumers must commit deduplication by this ID before ACK; redelivery is
    // an expected recovery case, not a second logical processing job.
  });
});
