import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LocationArrivalEvent } from '../packages/events/contract.js';

const fixture = vi.hoisted(() => ({ pool: undefined as pg.Pool | undefined }));
vi.mock('../services/notifications/src/db.js', () => ({
  getPool: () => {
    if (!fixture.pool) throw new Error('Disposable inbox database is not ready');
    return fixture.pool;
  },
}));

import {
  fanoutArrivalEvent,
  insertArrivalInboxNotification,
} from '../services/notifications/src/arrival.js';

function syntheticEvent(): LocationArrivalEvent {
  const id = randomUUID();
  return {
    id,
    type: 'location.arrival',
    version: 1,
    source: 'location',
    occurredAt: new Date().toISOString(),
    subject: id,
    requestId: 'synthetic-inbox-readiness',
    data: {
      groupId: randomUUID(),
      shareId: randomUUID(),
      alertId: id,
      arrivedUserId: randomUUID(),
    },
  };
}

// Only the pool configuration is injected: the real migrations and insert SQL run.
// Account eligibility remains a fixture; there is no production arrival consumer.
describe.skipIf(!process.env.ARRIVAL_READINESS_DATABASE_URL)(
  'Arrival inbox SQL readiness in a disposable PostgreSQL database',
  () => {
    beforeAll(async () => {
      const url = new URL(process.env.ARRIVAL_READINESS_DATABASE_URL!);
      if (!/^\/arrival_readiness_[a-f0-9]{32}$/.test(url.pathname)) {
        throw new Error('A uniquely named arrival_readiness fixture database is required');
      }
      fixture.pool = new pg.Pool({ connectionString: url.href, max: 4 });
      for (const name of ['001_notification_foundation.sql', '005_arrival_event_id.sql']) {
        await fixture.pool.query(
          readFileSync('services/notifications/migrations/' + name, 'utf8'),
        );
      }
    });

    afterAll(async () => {
      await fixture.pool?.end();
      fixture.pool = undefined;
    });

    it('concurrent duplicate inserts create exactly one actual event/recipient row', async () => {
      const event = syntheticEvent();
      const recipient = randomUUID();
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, () => insertArrivalInboxNotification(recipient, event)),
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
      const rows = await fixture.pool!.query(
        'SELECT kind,title FROM notifications WHERE event_id=$1 AND user_id=$2',
        [event.id, recipient],
      );
      expect(rows.rows).toEqual([{
        kind: 'location_arrival',
        title: 'A group member arrived at a saved place',
      }]);
    });

    it('partial fanout failure and redelivery recover without duplicating the committed row', async () => {
      const event = syntheticEvent();
      const first = randomUUID();
      const second = randomUUID();
      let failSecond = true;
      const adapters = {
        listEligibleGroupMembers: async () => [event.data.arrivedUserId, first, second],
        // Explicit synthetic status: not a stand-in for the missing Identity RPC in production.
        isCurrent: async () => true,
        isMuted: async () => false,
        insertInbox: async (userId: string, value: LocationArrivalEvent) => {
          if (userId === second && failSecond) {
            failSecond = false;
            throw new Error('Synthetic failure before the second inbox insert');
          }
          return insertArrivalInboxNotification(userId, value);
        },
      };
      await expect(fanoutArrivalEvent(event, adapters)).rejects.toThrow('Synthetic failure');
      const partial = await fixture.pool!.query(
        'SELECT user_id FROM notifications WHERE event_id=$1',
        [event.id],
      );
      expect(partial.rows).toEqual([{ user_id: first }]);
      await expect(fanoutArrivalEvent(event, adapters)).resolves.toBe(1);
      await expect(fanoutArrivalEvent(event, adapters)).resolves.toBe(0);
      const final = await fixture.pool!.query(
        'SELECT user_id FROM notifications WHERE event_id=$1',
        [event.id],
      );
      expect(final.rows.map(row => row.user_id).sort()).toEqual([first, second].sort());
    });

    it('the real insert honors current database mute state despite a stale adapter precheck', async () => {
      const event = syntheticEvent();
      const recipient = randomUUID();
      await fixture.pool!.query(
        'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
        [recipient, [event.data.groupId]],
      );
      await expect(fanoutArrivalEvent(event, {
        listEligibleGroupMembers: async () => [event.data.arrivedUserId, recipient],
        isCurrent: async () => true,
        isMuted: async () => false,
        insertInbox: insertArrivalInboxNotification,
      })).resolves.toBe(0);
      const rows = await fixture.pool!.query(
        'SELECT id FROM notifications WHERE event_id=$1',
        [event.id],
      );
      expect(rows.rowCount).toBe(0);
    });
  },
);
