// Synthetic adapter boundary checks; real provider/device acceptance is recorded separately.
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('../services/groups/src/db.js', () => ({ getPool: () => ({ query: f.query, connect: f.connect }) }));
const { childRoutes } = await import('../services/groups/src/children.js');
beforeEach(() => { f.query.mockReset(); f.query.mockResolvedValue({ rows: [], rowCount: 0 }); f.connect.mockReset(); });
it('denies unrelated members, teens, stale guardians and admin actors without a live child relationship before any mutation', async () => {
    const childId = randomUUID(), groupId = randomUUID();
    for (const role of ['unrelated-member', 'teen', 'withdrawn-guardian', 'admin-without-guardian-link']) {
        const actor = randomUUID();
        const children = vi.fn(async () => []);
        const app = Fastify();
        childRoutes(app, { userId: () => actor, children });
        try {
            for (const [method, suffix] of [['DELETE', ''], ['PUT', '/location'], ['DELETE', '/location']]) {
                const r = await app.inject({ method, url: `/v1/groups/children/${childId}/groups/${groupId}${suffix}` });
                expect(r.statusCode, role + method + suffix).toBe(404);
            }
            expect(children.mock.calls.length).toBe(3);
            expect(f.connect).not.toHaveBeenCalled();
            expect(f.query).not.toHaveBeenCalled();
        }
        finally {
            await app.close();
        }
    }
});
it('fails closed on Identity relationship lookup outage for reads and removals', async () => {
    const app = Fastify();
    childRoutes(app, { userId: () => randomUUID(), children: async () => { throw Error('synthetic Identity dependency unavailable'); } });
    try {
        const read = await app.inject({ method: 'GET', url: '/v1/groups/children' });
        expect(read.statusCode).toBeGreaterThanOrEqual(500);
        expect(read.json().items).toBeUndefined();
        const remove = await app.inject({ method: 'DELETE', url: `/v1/groups/children/${randomUUID()}/groups/${randomUUID()}` });
        expect(remove.statusCode).toBeGreaterThanOrEqual(500);
        expect(f.connect).not.toHaveBeenCalled();
        expect(f.query).not.toHaveBeenCalled();
    }
    finally {
        await app.close();
    }
});
it('ignores caller-controlled child query parameters and selects only Identity-derived child identifiers', async () => {
    const app = Fastify();
    childRoutes(app, { userId: () => randomUUID(), children: async () => [] });
    try {
        const other = randomUUID();
        const r = await app.inject({ method: 'GET', url: '/v1/groups/children?childId=' + other + '&guardianId=' + other });
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ items: [] });
        expect(f.query).toHaveBeenCalledTimes(1);
        expect(f.query.mock.calls[0][1]).toEqual([[]]);
        expect(f.connect).not.toHaveBeenCalled();
    }
    finally {
        await app.close();
    }
});
