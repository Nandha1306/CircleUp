import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { TicketService, type TicketRecord, type TicketStorage } from '../services/realtime/src/tickets.js';
import { Admission } from '../services/realtime/src/admission.js';
import { frame } from '../services/realtime/src/socket.js';

/** A labeled memory fixture for service decisions; Valkey atomicity is tested separately. */
function fixture() {
  const records = new Map<string, TicketRecord>();
  const storage: TicketStorage = {
    ready: async () => {}, close: () => {},
    save: async (ticket, actor) => { records.set(ticket, actor); return true; },
    take: async ticket => { const value = records.get(ticket); records.delete(ticket); return value; },
  };
  const revoked = vi.fn(async () => false);
  const service = new TicketService(storage, revoked);
  const actor = { userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 900_000 };
  return { service, storage, revoked, actor };
}

afterEach(() => vi.useRealTimers());

describe('ticket policy and strict frame shapes', () => {
  it('consumes once while preserving the longer access lifetime', async () => {
    const { service, actor } = fixture();
    const result = await service.issue(actor);
    expect(Date.parse(result.expiresAt)).toBeLessThan(actor.expiresAt);
    expect((await service.consume(result.ticket)).expiresAt).toBe(actor.expiresAt);
    await expect(service.consume(result.ticket)).rejects.toMatchObject({ code: 'INVALID_TICKET' });
  });
  it('rejects expired, malformed and newly revoked tickets', async () => {
    vi.useFakeTimers();
    const { service, actor, revoked } = fixture();
    const result = await service.issue(actor);
    vi.advanceTimersByTime(30_000);
    await expect(service.consume(result.ticket)).rejects.toMatchObject({ code: 'INVALID_TICKET' });
    await expect(service.consume('wrong')).rejects.toMatchObject({ code: 'INVALID_TICKET' });
    const next = await service.issue(actor);
    revoked.mockResolvedValue(true);
    await expect(service.consume(next.ticket)).rejects.toMatchObject({ code: 'INVALID_SESSION' });
    await expect(service.issue(actor)).rejects.toMatchObject({ code: 'INVALID_SESSION' });
  });
  it('caps ticket expiry at access expiry and propagates dependency failure', async () => {
    const { service, actor, storage } = fixture();
    actor.expiresAt = Date.now() + 1000;
    expect(Date.parse((await service.issue(actor)).expiresAt)).toBe(actor.expiresAt);
    storage.save = async () => { throw new Error('private provider failure'); };
    await expect(service.issue(actor)).rejects.toThrow();
  });
  it.each([
    'null', '[]', '{}', '{',
    JSON.stringify({ type: 'subscribe', groupId: 'invalid' }),
    JSON.stringify({ type: 'subscribe', groupId: randomUUID(), userId: randomUUID() }),
    JSON.stringify({ type: 'unsubscribe', groupId: randomUUID(), cursor: '1-0' }),
    JSON.stringify({ type: 'subscribe', groupId: randomUUID(), cursor: -1 }),
  ])('rejects invalid frame %s', value => expect(() => frame(value)).toThrow());
  it('bounds admission and permits a new window after expiry', () => {
    vi.useFakeTimers();
    const admission = new Admission();
    admission.take('actor', 1);
    expect(() => admission.take('actor', 1)).toThrow();
    vi.advanceTimersByTime(60_000);
    expect(() => admission.take('actor', 1)).not.toThrow();
  });
});
