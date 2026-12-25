import type { ValkeyReplay } from './replay.js';
import { groupInvalidation } from '../../../packages/events/group.js';

/** Bridge approved producer envelopes to non-sensitive invalidations, never raw payload forwarding. */
export async function ingestGroupEvent(
  store: ValkeyReplay,
  input: unknown
): Promise<void> {
  const event = groupInvalidation(input);
  await store.append(event.groupId, event.id, event.kind);
}
