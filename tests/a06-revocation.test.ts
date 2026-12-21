import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealtime } from '../services/realtime/src/app.js';
import { TicketService, type TicketRecord } from '../services/realtime/src/tickets.js';
import type { ReplayPage, ReplayStore } from '../services/realtime/src/replay.js';

const applications: ReturnType<typeof createRealtime>[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await Promise.all(applications.splice(0).map(app => app.close()));
});

/** Real HTTP/WebSocket transport; owner decisions and ticket storage are explicit fixtures. */
async function fixture(replay?: ReplayStore, revoked = vi.fn(async () => false)) {
  const actor = { userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 60_000 };
  const groupId = randomUUID();
  const records = new Map<string, TicketRecord>();
  const check = vi.fn(async () => ({ active: true, role: 1, revision: '1', groupFeaturesAvailable: true }));
  const tickets = new TicketService({
    ready: async () => {}, close: () => {},
    save: async (key, value) => { records.set(key, value); return true; },
    take: async key => { const value = records.get(key); records.delete(key); return value; },
  }, revoked);
  const app = createRealtime({
    verifier: { verify: async () => actor }, tickets,
    membership: { check, ready: async () => {}, close: () => {} },
    webOrigin: 'https://fixture.test', pollMs: 20, replay,
    ready: async () => {}, close: async () => {},
  }, true);
  applications.push(app);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const socket = new WebSocket(address.replace('http:', 'ws:') + '/v1/realtime/socket');
  sockets.push(socket);
  const frames: { type: string; code?: string }[] = [];
  socket.on('message', data => frames.push(JSON.parse(data.toString())));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify({ type: 'authenticate', ticket: (await tickets.issue(actor)).ticket }));
  await vi.waitFor(() => expect(frames).toContainEqual({ type: 'authenticated' }));
  return { socket, frames, revoked, check, groupId };
}

describe('A06 live authorization on actual sockets', () => {
  it('closes an authenticated idle socket after session revocation', async () => {
    const connection = await fixture();
    connection.revoked.mockResolvedValue(true);
    await vi.waitFor(() => expect(connection.socket.readyState).toBe(WebSocket.CLOSED));
    expect(connection.frames).toContainEqual({ type: 'error', code: 'INVALID_SESSION' });
  });

  it.each(['membership', 'policy', 'outage'])('rechecks %s without a replay store', async reason => {
    const connection = await fixture();
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId: connection.groupId }));
    await vi.waitFor(() => expect(connection.frames.some(frame => frame.type === 'subscribed')).toBe(true));
    if (reason === 'outage') connection.check.mockRejectedValue(new Error('private provider error'));
    else connection.check.mockResolvedValue({
      active: reason !== 'membership', role: 1, revision: '2', groupFeaturesAvailable: reason !== 'policy',
    });
    await vi.waitFor(() => expect(connection.socket.readyState).toBe(WebSocket.CLOSED));
    expect(connection.frames).toContainEqual({
      type: 'error', code: reason === 'outage' ? 'DEPENDENCY_UNAVAILABLE' : 'SUBSCRIPTION_DENIED',
    });
  });

  it('discards a pending replay page if membership is revoked during the read', async () => {
    let finish!: (page: ReplayPage) => void;
    const read = vi.fn(() => new Promise<ReplayPage>(resolve => { finish = resolve; }));
    const connection = await fixture({ read });
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId: connection.groupId }));
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    connection.check.mockResolvedValue({ active: false, role: 0, revision: '2', groupFeaturesAvailable: false });
    finish({ cursor: 'fixture', events: [], more: false, resync: true });
    await vi.waitFor(() => expect(connection.socket.readyState).toBe(WebSocket.CLOSED));
    expect(connection.frames.some(frame => ['resync_required', 'ready', 'event'].includes(frame.type))).toBe(false);
    expect(connection.frames).toContainEqual({ type: 'error', code: 'SUBSCRIPTION_DENIED' });
  });

  it('enforces revocation independently on two instances', async () => {
    const revoked = vi.fn(async () => false);
    const first = await fixture(undefined, revoked);
    const second = await fixture(undefined, revoked);
    const unaffected = await fixture();
    revoked.mockResolvedValue(true);
    await vi.waitFor(() => {
      expect(first.socket.readyState).toBe(WebSocket.CLOSED);
      expect(second.socket.readyState).toBe(WebSocket.CLOSED);
    });
    expect(unaffected.socket.readyState).toBe(WebSocket.OPEN);
  });
});
