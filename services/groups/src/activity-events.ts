import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { producerEnabled } from '../../../packages/events/producer.js';

type GroupNotice =
  | { type: 'join.requested'; groupId: string; userId: string; ownerId: string; joinRequestId: string }
  | { type: 'parent.requested'; groupId: string; userId: string; approvalId: string }
  | { type: 'invite.created'; groupId: string; inviteId: string; channel: 'email' }
  | { type: 'chat.changed'; groupId: string }
  | { type: 'chat.message'; groupId: string; actorId: string; activeReaderIds: string[]; caughtUpIds: string[] };

/** Persist a private, ID-only activity event beside the business transaction. */
export async function queueGroupNotice(db: PoolClient, notice: GroupNotice): Promise<void> {
  if (!producerEnabled()) return;

  const { type, ...data } = notice;

  const event = {
    // Reusing the invite's UUID makes a retried creation write the same event once.
    id: notice.type === 'invite.created' ? notice.inviteId : randomUUID(),
    type,
    version: 1,
    source: 'groups',
    occurredAt: new Date().toISOString(),
    subject: notice.groupId,
    requestId: randomUUID(),
    data,
  };

  validateEventEnvelope(event);
  await db.query(
    'INSERT INTO group_event_outbox(id,payload) VALUES($1,$2) ON CONFLICT(id) DO NOTHING',
    [event.id, event],
  );
}
