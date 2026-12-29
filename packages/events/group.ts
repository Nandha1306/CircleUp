import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';

const validator = new Ajv({ strict: false });
formats(validator);

const valid = validator.compile(
  JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')),
);

/** Business events whose only effect on open screens is "reload this circle". */
export const snapshotTypes: Record<string, readonly string[]> = {
  expenses: [
    'expense.created', 'expense.updated', 'expense.deleted',
    'settlement.created', 'settlement.confirmed', 'settlement.cancelled',
  ],
  events: ['event.changed'],
  media: ['photo.ready', 'photo.deleted', 'photo.removed_by_admin', 'media.folder.changed'],
};

/** What an open screen must do: reload the circle, or only its chat. */
type GroupKind = 'membership.changed' | 'share.stopped' | 'chat.changed' | 'snapshot.changed';

/** Select replay-safe metadata only after validating the existing producer contract. */
export function groupInvalidation(input: unknown): {
  id: string;
  groupId: string;
  kind: GroupKind;
} {
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 16_384)
    throw new Error('INVALID_GROUP_EVENT');
  if (!valid(input)) throw new Error('INVALID_GROUP_EVENT');

  const event = input as {
    id: string;
    type:
      | 'membership.changed'
      | 'chat.changed'
      | 'share.stopped'
      | 'location.changed'
      | 'call.ringing'
      | 'call.changed'
      | 'call.ended'
      | 'poll.created'
      | 'poll.vote.changed'
      | 'poll.closed'
      | (string & {});
    source: string;
    subject: string;
    data: { groupId: string; pollId?: string };
  };

  if (
    snapshotTypes[event.source]?.includes(event.type) ||
    (['membership.changed', 'chat.changed'].includes(event.type) && event.source === 'groups') ||
    (['share.stopped', 'location.changed'].includes(event.type) && event.source === 'location') ||
    (['call.ringing', 'call.changed', 'call.ended'].includes(event.type) &&
      event.source === 'calls') ||
    (['poll.created', 'poll.vote.changed', 'poll.closed'].includes(event.type) &&
      event.source === 'events' &&
      event.subject === event.data.pollId)
  ) {
    const kind: GroupKind =
      event.type === 'membership.changed' ||
      event.type === 'share.stopped' ||
      event.type === 'chat.changed'
        ? (event.type as GroupKind)
        : 'snapshot.changed';

    return { id: event.id.toLowerCase(), groupId: event.data.groupId.toLowerCase(), kind };
  }

  throw new Error('UNSUPPORTED_GROUP_EVENT');
}
