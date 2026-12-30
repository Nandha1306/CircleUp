// Synthetic adapter boundary checks; real provider/device acceptance is recorded separately.
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ fresh: [], pending: [], acked: [], saved: new Set(), failUser: '', fail: true, query: vi.fn(), recover: vi.fn() }));
vi.mock('../services/notifications/src/db.js', () => ({ getPool: () => ({ query: f.query }) }));
vi.mock('../packages/events/stream.js', () => ({ EventStream: class {
        async ready() { }
        async group() { }
        async recover(...args) { f.recover(...args); return { cursor: '0-0', entries: [...f.pending] }; }
        async read() { return f.fresh.splice(0); }
        async ack(id) { f.acked.push(id); f.pending = f.pending.filter(e => e.id !== id); }
        close() { }
    } }));
const { ArrivalConsumer } = await import('../services/notifications/src/arrival-consumer.js');
beforeEach(() => {
    f.fresh = [];
    f.pending = [];
    f.acked = [];
    f.saved.clear();
    f.fail = true;
    f.query.mockReset();
    f.recover.mockReset();
    f.query.mockImplementation(async (sql, args) => {
        if (sql.includes('INSERT INTO notifications')) {
            const user = String(args[1]);
            if (user === f.failUser && f.fail) {
                f.fail = false;
                throw Error('synthetic temporary insert failure');
            }
            const key = args[0] + ':' + user;
            if (f.saved.has(key))
                return { rowCount: 0, rows: [] };
            f.saved.add(key);
            return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
    });
});
function fixture() { const actor = randomUUID(), a = randomUUID(), b = randomUUID(), id = randomUUID(); f.failUser = b; const event = { id, type: 'location.arrival', version: 1, source: 'location', occurredAt: new Date().toISOString(), subject: id, requestId: randomUUID(), data: { groupId: randomUUID(), shareId: randomUUID(), alertId: id, arrivedUserId: actor } }; const entry = { id: '1-0', body: JSON.stringify(event) }; f.fresh.push(entry); return { actor, a, b, event, entry }; }
it('keeps a partial arrival pending, rechecks live eligibility and acknowledges only after retry persistence', async () => {
    const v = fixture();
    const checks = { isCurrent: vi.fn(async () => true) };
    const c = new ArrivalConsumer('redis://synthetic', async () => [v.actor, v.a, v.b], checks);
    try {
        await expect(c.tick()).rejects.toThrow('Arrival pending retry');
        expect(f.acked).toEqual([]);
        expect(f.saved.size).toBe(1);
        f.pending = [v.entry];
        expect(await c.tick()).toBe(1);
        expect(f.saved.size).toBe(2);
        expect(f.acked).toEqual(['1-0']);
        expect(f.recover.mock.calls.every(a => a[2] === 60000)).toBe(true);
        f.fresh.push({ ...v.entry, id: '2-0' });
        expect(await c.tick()).toBe(0);
        expect(f.saved.size).toBe(2);
        expect(f.acked).toEqual(['1-0', '2-0']);
        expect(checks.isCurrent.mock.calls.length).toBeGreaterThan(3);
    }
    finally {
        c.close();
    }
});
it('acknowledges a withdrawn queued arrival without notifying the remaining recipient on retry', async () => {
    const v = fixture();
    let current = true;
    const c = new ArrivalConsumer('redis://synthetic', async () => [v.actor, v.a, v.b], { isCurrent: async () => current });
    try {
        await expect(c.tick()).rejects.toThrow('Arrival pending retry');
        expect(f.saved.size).toBe(1);
        f.pending = [v.entry];
        current = false;
        expect(await c.tick()).toBe(0);
        expect(f.saved.size).toBe(1);
        expect(f.saved.has(v.event.id + ':' + v.b)).toBe(false);
        expect(f.acked).toEqual(['1-0']);
    }
    finally {
        c.close();
    }
});
