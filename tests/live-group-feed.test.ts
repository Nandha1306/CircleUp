import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import type { EventStream } from '../packages/events/stream.js';
import { GroupFeed } from '../services/realtime/src/group-feed.js';

/** A producer message with only ids, as the services write it. */
function envelope(source: string, type: string, data: Record<string, unknown>) {
  const groupId = randomUUID();

  return {
    id: randomUUID(),
    type,
    source,
    version: 1,
    occurredAt: new Date().toISOString(),
    subject: groupId,
    requestId: randomUUID(),
    data: { groupId, ...data },
  };
}

/** Run one feed pass over the messages and report what reached the circle cache. */
async function project(source: 'expenses' | 'events' | 'groups' | 'media', events: object[]) {
  const stream = {
    recover: vi.fn().mockResolvedValue({ cursor: '0-0', entries: [] }),
    read: vi.fn().mockResolvedValue(events.map((event, index) => ({ id: String(index), body: JSON.stringify(event) }))),
    ack: vi.fn(),
    deadLetter: vi.fn(),
  };
  const replay = { append: vi.fn() };
  const pool = { query: vi.fn().mockResolvedValue({ rows: [{ attempts: 1 }] }) };

  await new GroupFeed(source, stream as unknown as EventStream, replay, pool as unknown as Pool).tick();

  return { stream, replay, pool };
}

const id = () => randomUUID();

it.each([
  ['expenses', 'expense.created', { expenseId: id(), actorId: id() }],
  ['expenses', 'expense.updated', { expenseId: id(), actorId: id() }],
  ['expenses', 'expense.deleted', { expenseId: id(), actorId: id() }],
  ['expenses', 'settlement.created', { settlementId: id(), actorId: id() }],
  ['expenses', 'settlement.cancelled', { settlementId: id(), actorId: id() }],
  ['expenses', 'settlement.confirmed', { settlementId: id(), actorId: id(), payerId: id() }],
  ['events', 'event.changed', { eventId: id(), action: 'rsvp' }],
  ['media', 'photo.ready', { photoId: id(), actorId: id() }],
  ['media', 'photo.deleted', { photoId: id() }],
  ['media', 'media.folder.changed', { folderId: id(), action: 'create' }],
] as const)('%s %s refreshes only its own circle', async (source, type, data) => {
  const event = envelope(source, type, data);
  const { stream, replay } = await project(source, [event]);

  expect(replay.append).toHaveBeenCalledExactlyOnceWith(event.data.groupId, event.id, 'snapshot.changed');
  expect(stream.ack).toHaveBeenCalledOnce();
});

it('marks a chat message so open screens reload only the chat', async () => {
  const event = envelope('groups', 'chat.changed', {});
  const { stream, replay } = await project('groups', [event]);

  expect(replay.append).toHaveBeenCalledExactlyOnceWith(event.data.groupId, event.id, 'chat.changed');
  expect(stream.ack).toHaveBeenCalledOnce();
});

it('still projects Groups membership changes into the circle cache', async () => {
  const event = envelope('groups', 'membership.changed', {
    userId: id(), action: 'joined', revision: 3,
  });
  const { stream, replay, pool } = await project('groups', [event]);

  expect(replay.append).toHaveBeenCalledExactlyOnceWith(event.data.groupId, event.id, 'membership.changed');
  expect(pool.query).not.toHaveBeenCalled();
  expect(stream.ack).toHaveBeenCalledOnce();
});

it('passes over messages that change nothing on screen', async () => {
  const submitted = envelope('media', 'photo.submitted', { photoId: id() });
  const { stream, replay, pool } = await project('media', [submitted]);

  expect(replay.append).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
  expect(stream.ack).toHaveBeenCalledOnce();
});

it.each([
  ['join.requested', { userId: id(), ownerId: id(), joinRequestId: id() }],
  ['parent.requested', { userId: id(), approvalId: id() }],
  ['invite.created', { inviteId: id(), channel: 'email' }],
] as const)('acknowledges private Groups %s messages without quarantining them', async (type, data) => {
  const event = envelope('groups', type, data);
  const { stream, replay, pool } = await project('groups', [event]);

  expect(replay.append).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
  expect(stream.ack).toHaveBeenCalledOnce();
  expect(stream.deadLetter).not.toHaveBeenCalled();
});

it('passes over an Expenses policy change without quarantining it', async () => {
  const change = envelope('expenses', 'policy.changed', {});
  const policy = { ...change, data: { policyId: id(), revision: 2, scope: { type: 'global' } } };
  const { replay, pool, stream } = await project('expenses', [policy]);

  expect(replay.append).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
  expect(stream.ack).toHaveBeenCalledOnce();
});

it('refuses an expense event that arrives on another producer stream', async () => {
  const forged = envelope('events', 'expense.deleted', { expenseId: id(), actorId: id() });
  const { replay, pool } = await project('events', [forged]);

  expect(replay.append).not.toHaveBeenCalled();
  expect(pool.query).toHaveBeenCalled();
});
