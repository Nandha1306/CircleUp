import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { EventStream } from '../packages/events/stream.js';
import { GroupFeed } from '../services/realtime/src/group-feed.js';

describe('poll group feed projection', () => {
  function envelope(type: string, source = 'events') {
    const groupId = randomUUID();
    const pollId = randomUUID();
    return { id: randomUUID(), type, source, version: 1, occurredAt: new Date().toISOString(),
      subject: pollId, requestId: randomUUID(), data: { groupId, pollId } };
  }

  it('projects only validated poll metadata and acknowledges unrelated Events messages', async () => {
    const poll = envelope('poll.created');
    const reminder = { ...envelope('event.reminder_due'), data: {
      groupId: randomUUID(), eventId: randomUUID(), occurrenceId: randomUUID(),
    } };
    const stream = {
      recover: vi.fn().mockResolvedValue({ cursor: '0-0', entries: [] }),
      read: vi.fn().mockResolvedValue([poll, reminder].map((event, index) => ({ id: String(index), body: JSON.stringify(event) }))),
      ack: vi.fn(), deadLetter: vi.fn(),
    };
    const replay = { append: vi.fn() };
    const feed = new GroupFeed('events', stream as unknown as EventStream, replay, {} as Pool);
    expect(await feed.tick()).toBe(2);
    expect(replay.append).toHaveBeenCalledOnce();
    expect(replay.append).toHaveBeenCalledWith(poll.data.groupId, poll.id, 'snapshot.changed');
    expect(stream.ack).toHaveBeenCalledTimes(2);
  });

  it('quarantines wrong-source and malformed messages without projecting them', async () => {
    const wrong = envelope('poll.created', 'groups');
    const malformed = { ...envelope('poll.vote.changed'), data: { groupId: randomUUID(), pollId: 'bad' } };
    const mismatched = { ...envelope('poll.created'), subject: randomUUID() };
    const stream = {
      recover: vi.fn().mockResolvedValue({ cursor: '0-0', entries: [] }),
      read: vi.fn().mockResolvedValue([wrong, malformed, mismatched].map((event, index) => ({ id: String(index), body: JSON.stringify(event) }))),
      ack: vi.fn(), deadLetter: vi.fn(),
    };
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ attempts: 5 }] }) };
    const replay = { append: vi.fn() };
    const feed = new GroupFeed('events', stream as unknown as EventStream, replay, pool as unknown as Pool);
    await feed.tick();
    expect(replay.append).not.toHaveBeenCalled();
    expect(stream.deadLetter).toHaveBeenCalledTimes(3);
    expect(stream.ack).toHaveBeenCalledTimes(3);
  });
});
