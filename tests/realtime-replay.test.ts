import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ValkeyReplay } from '../services/realtime/src/replay.js';
import { groupInvalidation } from '../packages/events/group.js';
import { parseCursor } from '../packages/realtime-client/protocol.js';

describe('replay-safe protocol', () => {
  it('rejects unbound/unsafe bookmarks', () => {
    for (const cursor of ['1-0', 'not-a-cursor', `${randomUUID()}/${randomUUID()}/9007199254740999`]) {
      expect(parseCursor(cursor)).toBeUndefined();
    }
  });
  it('does not turn private revocation data into a group event', () => {
    const userId = randomUUID();
    expect(() => groupInvalidation({ id: randomUUID(), type: 'account.revoked', version: 1,
      source: 'identity', occurredAt: new Date().toISOString(), subject: userId, requestId: 'audit',
      data: { userId, sessionId: randomUUID() } })).toThrow('UNSUPPORTED_GROUP_EVENT');
  });
});

describe.skipIf(process.env.REPLAY_TEST !== '1')('bounded replay on real Valkey', () => {
  let store: ValkeyReplay;
  beforeAll(async () => { store = new ValkeyReplay(process.env.REALTIME_REPLAY_URL!); await store.ready(); });
  afterAll(() => store?.close());

  it('preserves append order, deduplicates retries and pages concurrent writes', async () => {
    const group = randomUUID();
    const initial = await store.read(group);
    expect(initial.resync).toBe(true);
    const id = randomUUID();
    await Promise.all(Array.from({ length: 8 }, () => store.append(group, id, 'snapshot.changed')));
    expect((await store.read(group, initial.cursor)).events).toHaveLength(1);
    await Promise.all(Array.from({ length: 110 }, () => store.append(group, randomUUID(), 'snapshot.changed')));
    const first = await store.read(group, initial.cursor);
    expect(first.events).toHaveLength(100);
    expect(first.more).toBe(true);
    const next = await store.read(group, first.cursor);
    expect(next.events).toHaveLength(11);
    expect(next.more).toBe(false);
    expect(new Set([...first.events, ...next.events].map(e => e.cursor)).size).toBe(111);
  });
  it('resyncs future, wrong-group and legacy cursors without exposing another group', async () => {
    const group = randomUUID();
    const head = await store.read(group);
    expect((await store.read(randomUUID(), head.cursor)).resync).toBe(true);
    expect((await store.read(group, head.cursor.replace(/\/0$/, '/100'))).resync).toBe(true);
    expect((await store.read(group, '1-0')).resync).toBe(true);
  });
  it('canonicalizes uppercase UUIDs so clients cannot accidentally subscribe to a separate cache', async () => {
    const group = randomUUID();
    const head = await store.read(group.toUpperCase());
    await store.append(group, randomUUID(), 'snapshot.changed');
    expect((await store.read(group.toUpperCase(), head.cursor)).events).toHaveLength(1);
  });
  it('detects trimmed history while retaining the exact last-trimmed boundary', async () => {
    const small = new ValkeyReplay(process.env.REALTIME_REPLAY_URL!, 60_000, 2);
    try {
      const group = randomUUID();
      const empty = await small.read(group);
      await small.append(group, randomUUID(), 'snapshot.changed');
      const first = await small.read(group, empty.cursor);
      await small.append(group, randomUUID(), 'snapshot.changed');
      await small.append(group, randomUUID(), 'snapshot.changed');
      expect((await small.read(group, empty.cursor)).resync).toBe(true);
      expect((await small.read(group, first.cursor)).events).toHaveLength(2);
    } finally { small.close(); }
  });
  it('detects actual Redis expiry and new generation after idle history expires', async () => {
    const short = new ValkeyReplay(process.env.REALTIME_REPLAY_URL!, 80, 10);
    try {
      const group = randomUUID();
      const before = await short.read(group);
      await new Promise(resolve => setTimeout(resolve, 130));
      const after = await short.read(group, before.cursor);
      expect(after.resync).toBe(true);
      expect(parseCursor(after.cursor)!.generation).not.toBe(parseCursor(before.cursor)!.generation);
    } finally { short.close(); }
  });
});
