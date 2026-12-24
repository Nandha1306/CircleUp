import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import Redis from 'ioredis';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import {
  EventStream,
  identityStream,
  revocationGroup,
  deadLetterStream,
} from '../packages/events/stream.js';
import { revocationEvent, type RevocationEvent } from '../packages/events/contract.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { SessionQueries } from '../services/identity/src/sessions/repository.js';
import { OutboxRepository, enqueueRevocation } from '../services/identity/src/events/repository.js';
import { OutboxPublisher } from '../services/identity/src/events/publisher.js';
import { migrateRealtime, realtimePool } from '../services/realtime/src/events/database.js';
import { RevocationRepository } from '../services/realtime/src/events/repository.js';
import { RevocationConsumer } from '../services/realtime/src/events/consumer.js';

describe.skipIf(process.env.EVENTS_TEST !== '1')(
  'transactional events with PostgreSQL and Valkey',
  { timeout: 30_000 },
  () => {
    let identity: ReturnType<typeof createIdentityPool>;
    let realtime: ReturnType<typeof realtimePool>;
    let stream: EventStream;
    let raw: Redis;
    let outbox: OutboxRepository;
    let receipts: RevocationRepository;
    const events: RevocationEvent[] = [];
    const accounts: string[] = [];

    function event(): RevocationEvent {
      const userId = randomUUID();

      const value = revocationEvent({
        id: randomUUID(),
        type: 'account.revoked',
        version: 1,
        source: 'identity',
        occurredAt: new Date().toISOString(),
        subject: userId,
        requestId: randomUUID(),
        data: { userId, sessionId: randomUUID() },
      });

      events.push(value);
      return value;
    }

    async function queued() {
      const value = event();
      const client = await identity.connect();

      try {
        await enqueueRevocation(client, value);
      } finally {
        client.release();
      }

      return value;
    }

    async function child(
      mode: 'publish' | 'consume',
      crash?: string,
      beforeCommit?: string,
    ): Promise<number | null> {
      return new Promise((resolveExit, reject) => {
        const worker = spawn(
          process.execPath,
          ['--import', 'tsx', resolve('tests/helpers/event-process.mts'), mode],
          {
            env: {
              ...process.env,
              CRASH_EVENT_ID: crash ?? '',
              BEFORE_COMMIT_EVENT_ID: beforeCommit ?? '',
            },
            stdio: 'ignore',
          },
        );

        const timeout = setTimeout(() => {
          worker.kill();
          reject(new Error('Worker failed to exit'));
        }, 15_000);

        worker.once('error', reject);

        worker.once('exit', code => {
          clearTimeout(timeout);
          resolveExit(code);
        });
      });
    }

    beforeAll(async () => {
      // Explicit fixture flag and separate URLs are required; ordinary test commands never connect.
      identity = createIdentityPool();
      realtime = realtimePool();
      await migrateIdentity(identity);
      await migrateRealtime(realtime);
      await migrateRealtime(realtime);
      stream = new EventStream(process.env.EVENTS_VALKEY_URL!);
      raw = new Redis(process.env.EVENTS_VALKEY_URL!, { maxRetriesPerRequest: 0 });
      await stream.ready();
      await stream.group();
      outbox = new OutboxRepository(identity);
      receipts = new RevocationRepository(realtime);
      await receipts.ready();
    });

    afterAll(async () => {
      stream?.close();
      raw?.disconnect();

      if (identity) {
        await identity.query('DELETE FROM identity.event_outbox WHERE id=ANY($1::uuid[])', [
          events.map(e => e.id),
        ]);

        await identity.query('DELETE FROM identity.accounts WHERE id=ANY($1::uuid[])', [accounts]);
        await identity.end();
      }

      if (realtime) {
        await realtime.query(
          'DELETE FROM realtime.processed_events WHERE event_id=ANY($1::uuid[])',
          [events.map(e => e.id)],
        );

        await realtime.query(
          'DELETE FROM realtime.revoked_sessions WHERE source_event_id=ANY($1::uuid[])',
          [events.map(e => e.id)],
        );

        await realtime.end();
      }
    });

    it('commits one event with revocation and rolls back both when outbox insertion fails', async () => {
      const user = randomUUID();
      const session = randomUUID();
      accounts.push(user);

      await identity.query(
        `INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,region,consent_version,registration_policy_version)
      VALUES($1,$2,now(),'Test','2000-01-01','IN','v1',1)`,
        [user, `${user}@example.test`],
      );

      await identity.query(
        "INSERT INTO identity.sessions(id,account_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [session, user],
      );

      const client = await identity.connect();

      try {
        await client.query('BEGIN');

        await expect(
          new SessionQueries(client).revoke(session, new Date(), 'x'.repeat(201)),
        ).rejects.toThrow('INVALID_EVENT');

        await client.query('ROLLBACK');

        expect(
          (await identity.query('SELECT revoked_at FROM identity.sessions WHERE id=$1', [session]))
            .rows[0].revoked_at,
        ).toBeNull();

        await client.query('BEGIN');
        await new SessionQueries(client).revoke(session, new Date(), 'test-request');
        await new SessionQueries(client).revoke(session, new Date(), 'repeat-request');
        await client.query('COMMIT');

        const rows = (
          await identity.query('SELECT payload FROM identity.event_outbox WHERE session_id=$1', [
            session,
          ])
        ).rows;

        expect(rows).toHaveLength(1);
        events.push(rows[0].payload);
        expect(rows[0].payload.requestId).toBe('test-request');
      } finally {
        client.release();
      }
    });

    it('leases disjoint batches and fences a stale publisher token', async () => {
      const value = await queued();
      const claims = (await Promise.all([outbox.claim(100), outbox.claim(100)])).flat();
      const own = claims.filter(c => c.id === value.id);
      expect(own).toHaveLength(1);
      await outbox.published({ ...own[0], leaseToken: randomUUID() });

      expect(
        (
          await identity.query('SELECT published_at FROM identity.event_outbox WHERE id=$1', [
            value.id,
          ])
        ).rows[0].published_at,
      ).toBeNull();

      for (const claim of claims) await outbox.retry(claim);

      await identity.query(
        'UPDATE identity.event_outbox SET next_attempt_at=now() WHERE published_at IS NULL',
      );
    });

    it('retains pending events on broker failure and republishes the identical envelope after recovery', async () => {
      const value = await queued();

      await new OutboxPublisher(outbox, {
        publish: async () => {
          throw new Error('offline');
        },
      }).tick();

      const row = (
        await identity.query('SELECT * FROM identity.event_outbox WHERE id=$1', [value.id])
      ).rows[0];

      expect(row.published_at).toBeNull();
      expect(row.payload).toEqual(value);

      await identity.query(
        'UPDATE identity.event_outbox SET next_attempt_at=now() WHERE published_at IS NULL',
      );

      // Other maintained suites can leave revocations ahead of this event; each pass is bounded.
      const recovering = new OutboxPublisher(outbox, stream);

      await vi.waitFor(
        async () => {
          await recovering.tick();

          expect(
            (
              await identity.query('SELECT published_at FROM identity.event_outbox WHERE id=$1', [
                value.id,
              ])
            ).rows[0].published_at,
          ).not.toBeNull();
        },
        { timeout: 5000, interval: 25 },
      );
    });

    it('keeps events pending on an actual disconnected transport and reconnects for delivery', async () => {
      const value = await queued();
      const disconnected = new EventStream(process.env.EVENTS_VALKEY_URL!);
      await disconnected.ready();
      disconnected.close();
      await new OutboxPublisher(outbox, disconnected).tick();

      expect(
        (
          await identity.query('SELECT published_at FROM identity.event_outbox WHERE id=$1', [
            value.id,
          ])
        ).rows[0].published_at,
      ).toBeNull();

      await disconnected.ready();

      await identity.query('UPDATE identity.event_outbox SET next_attempt_at=now() WHERE id=$1', [
        value.id,
      ]);

      try {
        await new OutboxPublisher(outbox, disconnected).tick();
      } finally {
        disconnected.close();
      }

      expect(
        (
          await identity.query('SELECT published_at FROM identity.event_outbox WHERE id=$1', [
            value.id,
          ])
        ).rows[0].published_at,
      ).not.toBeNull();
    });

    it('rolls back a new receipt/effect on failure and admits one concurrent application', async () => {
      const value = event();

      await expect(
        receipts.apply(value, async () => {
          throw new Error('injected');
        }),
      ).rejects.toThrow('injected');

      expect(
        (
          await realtime.query('SELECT * FROM realtime.processed_events WHERE event_id=$1', [
            value.id,
          ])
        ).rowCount,
      ).toBe(0);

      expect(
        (
          await realtime.query('SELECT * FROM realtime.revoked_sessions WHERE session_id=$1', [
            value.data.sessionId,
          ])
        ).rowCount,
      ).toBe(0);

      let effects = 0;

      const applied = await Promise.all(
        Array.from({ length: 8 }, () =>
          receipts.apply(value, async () => {
            effects++;
          }),
        ),
      );

      expect(applied.filter(Boolean)).toHaveLength(1);
      expect(effects).toBe(1);
    });

    it('restarts a publisher after XADD-before-mark and preserves the stable business ID', async () => {
      const value = await queued();
      expect(await child('publish', value.id)).toBe(71);

      expect(
        (
          await identity.query('SELECT published_at FROM identity.event_outbox WHERE id=$1', [
            value.id,
          ])
        ).rows[0].published_at,
      ).toBeNull();

      await identity.query(
        "UPDATE identity.event_outbox SET lease_until=now()-interval '1 second' WHERE id=$1",
        [value.id],
      );

      expect(await child('publish')).toBe(0);
      const entries = await raw.xrange(identityStream, '-', '+');

      // Retained stream history may contain malformed fixtures from earlier runs.
      const copies = entries.filter(([, fields]) => {
        try {
          return JSON.parse(fields[1]).id === value.id;
        } catch {
          return false;
        }
      });

      expect(copies).toHaveLength(2);
    });

    it('restarts a consumer after COMMIT-before-ACK and applies the persistent effect once', async () => {
      const value = event();
      await stream.publish(JSON.stringify(value));
      expect(await child('consume', value.id)).toBe(72);

      const first = (
        await realtime.query(
          'SELECT processed_at FROM realtime.processed_events WHERE event_id=$1',
          [value.id],
        )
      ).rows[0];

      expect(first).toBeDefined();
      expect(await child('consume')).toBe(0);

      expect(
        (
          await realtime.query(
            'SELECT processed_at FROM realtime.processed_events WHERE event_id=$1',
            [value.id],
          )
        ).rows,
      ).toEqual([first]);

      expect(
        (
          await realtime.query('SELECT * FROM realtime.revoked_sessions WHERE session_id=$1', [
            value.data.sessionId,
          ])
        ).rowCount,
      ).toBe(1);

      expect(((await raw.xpending(identityStream, revocationGroup)) as [number])[0]).toBe(0);
    });

    it('rolls back a terminated consumer transaction and recovers the pending entry after restart', async () => {
      const value = event();
      await stream.publish(JSON.stringify(value));
      expect(await child('consume', undefined, value.id)).toBe(73);

      expect(
        (
          await realtime.query('SELECT * FROM realtime.processed_events WHERE event_id=$1', [
            value.id,
          ])
        ).rowCount,
      ).toBe(0);

      expect(
        (
          await realtime.query('SELECT * FROM realtime.revoked_sessions WHERE session_id=$1', [
            value.data.sessionId,
          ])
        ).rowCount,
      ).toBe(0);

      expect(await child('consume')).toBe(0);

      expect(
        (
          await realtime.query('SELECT * FROM realtime.processed_events WHERE event_id=$1', [
            value.id,
          ])
        ).rowCount,
      ).toBe(1);

      expect(((await raw.xpending(identityStream, revocationGroup)) as [number])[0]).toBe(0);
    });

    it('durably counts poison attempts, preserves dead letters before ACK and keeps originals on DLQ failure', async () => {
      const id = await stream.publish('{invalid');
      const entry = (await stream.read('poison-test')).find(e => e.id === id)!;
      const consumer = new RevocationConsumer(receipts, stream, 'poison-test', 0, 2);
      await consumer.process(entry);
      const original = stream.deadLetter.bind(stream);

      stream.deadLetter = async () => {
        throw new Error('DLQ offline');
      };

      try {
        await expect(consumer.process(entry)).rejects.toThrow('DLQ offline');
      } finally {
        stream.deadLetter = original;
      }

      expect(
        ((await raw.xpending(identityStream, revocationGroup)) as [number])[0],
      ).toBeGreaterThan(0);

      await new RevocationConsumer(receipts, stream, 'restarted-poison', 0, 2).process(entry);

      expect(
        (await raw.xrange(deadLetterStream, '-', '+')).some(([, fields]) => fields.includes(id)),
      ).toBe(true);

      expect(((await raw.xpending(identityStream, revocationGroup)) as [number])[0]).toBe(0);
    });
  },
);
