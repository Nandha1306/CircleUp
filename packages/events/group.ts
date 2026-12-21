import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';

const validator = new Ajv({ strict: false });
formats(validator);
const valid = validator.compile(JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')));

/** Select replay-safe metadata only after validating the existing producer contract. */
export function groupInvalidation(input: unknown): {
  id: string; groupId: string; kind: 'membership.changed' | 'share.stopped' | 'snapshot.changed';
} {
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 16_384) throw new Error('INVALID_GROUP_EVENT');
  if (!valid(input)) throw new Error('INVALID_GROUP_EVENT');
  const event = input as { id: string; type: 'membership.changed' | 'share.stopped' | 'location.changed'; source: string; data: { groupId: string } };
  if (event.type === 'membership.changed' && event.source === 'groups' ||
      ['share.stopped', 'location.changed'].includes(event.type) && event.source === 'location') {
    return { id: event.id.toLowerCase(), groupId: event.data.groupId.toLowerCase(), kind: event.type === 'location.changed' ? 'snapshot.changed' : event.type };
  }
  throw new Error('UNSUPPORTED_GROUP_EVENT');
}
