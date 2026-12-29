import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { validateEventEnvelope } from '../packages/events/contract';
import { queueGroupNotice } from '../services/groups/src/activity-events';

it('writes strict ID-only group activity envelopes to the transactional outbox', async () => {
  vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  const groupId = randomUUID();
  const userId = randomUUID();
  const inviteId = randomUUID();
  const payloads: unknown[] = [];
  const client = {
    query: async (_sql: string, values: unknown[]) => {
      payloads.push(values[1]);
      return { rowCount: 1, rows: [] };
    },
  } as unknown as PoolClient;

  try {
    await queueGroupNotice(client, {
      type: 'join.requested', groupId, userId, ownerId: randomUUID(), joinRequestId: randomUUID(),
    });
    await queueGroupNotice(client, {
      type: 'parent.requested', groupId, userId, approvalId: randomUUID(),
    });
    await queueGroupNotice(client, { type: 'invite.created', groupId, inviteId, channel: 'email' });

    expect(payloads).toHaveLength(3);
    for (const payload of payloads) validateEventEnvelope(payload);
    const events = payloads as { id: string; type: string; data: Record<string, unknown> }[];
    expect(events.map(payload => payload.data.type)).toEqual([undefined, undefined, undefined]);
    expect(events.map(payload => payload.type)).toEqual([
      'join.requested', 'parent.requested', 'invite.created',
    ]);
    expect(events[2].id).toBe(inviteId);
  } finally {
    vi.unstubAllEnvs();
  }
});
