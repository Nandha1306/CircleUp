import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PollRepository } from '../services/events/src/polls.js';
import { ProducerOutbox } from '../packages/events/producer.js';
import { EventStream } from '../packages/events/stream.js';
import { GroupFeed } from '../services/realtime/src/group-feed.js';
import { ValkeyReplay } from '../services/realtime/src/replay.js';

describe.skipIf(process.env.EVENTS_DB_TEST !== '1' || !process.env.POLL_EVENTS_VALKEY_URL)(
  'poll publication and realtime projection with PostgreSQL and Valkey', () => {
    it('retries a cache outage and deduplicates a republished event', async () => {
      const schema = 'cu074_feed_' + randomUUID().replaceAll('-', '');
      const name = 'cu074-test-' + randomUUID();
      const group = randomUUID();
      const url = process.env.POLL_EVENTS_VALKEY_URL!;
      const pool = new pg.Pool({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
      const redis = new Redis(url);
      const stream = new EventStream(url, name, name);
      const replay = new ValkeyReplay(url);
      try {
        await pool.query('CREATE SCHEMA ' + schema);
        for (const file of ['001_events.sql', '002_polls.sql', '003_poll_closing.sql']) {
          await pool.query(readFileSync(new URL('../services/events/migrations/' + file, import.meta.url), 'utf8'));
        }
        const repo = new PollRepository(pool);
        const creator = randomUUID();
        const poll = await repo.create(group, creator, randomUUID(), {
          question: 'Where?', options: ['Park', 'Cafe'], closesAt: '2099-01-01T00:00:00.000Z',
        });
        await stream.ready(); await stream.group();
        const publisher = new ProducerOutbox(pool, 'events');
        let body = '';
        await publisher.tick(async value => { body = value; await stream.publish(value); });
        expect(body).toBeTruthy();
        const cursor = (await replay.read(group)).cursor;
        let available = false;
        const feed = new GroupFeed('events', stream, {
          append: (...args) => available ? replay.append(...args) : Promise.reject(Error('cache offline')),
        }, pool, 0);
        await expect(feed.tick()).rejects.toThrow('cache offline');
        available = true;
        await feed.tick();
        await stream.publish(body);
        await feed.tick();
        const page = await replay.read(group, cursor);
        expect(page.events).toHaveLength(1);
        expect(page.events[0]).toMatchObject({ id: JSON.parse(body).id, kind: 'snapshot.changed', groupId: group });
        await repo.close(group, poll.id, creator, 'member', randomUUID());
        let closedBody = '';
        await publisher.tick(async value => { closedBody = value; await stream.publish(value); });
        expect(JSON.parse(closedBody).type).toBe('poll.closed');
        await feed.tick();
        await stream.publish(closedBody);
        await feed.tick();
        const closedPage = await replay.read(group, page.cursor);
        expect(closedPage.events).toHaveLength(1);
        expect(closedPage.events[0]).toMatchObject({
          id: JSON.parse(closedBody).id, kind: 'snapshot.changed', groupId: group,
        });
      } finally {
        await redis.del(name, name + '.dead-letter', 'realtime:replay:{' + group + '}');
        redis.disconnect(); stream.close(); replay.close();
        try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } finally { await pool.end(); }
      }
    }, 30_000);
  },
);
