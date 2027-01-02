const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A cursor is group-bound and generation-bound; clients never invent the next bookmark. */
export function parseCursor(
  cursor: string
): { groupId: string; generation: string; sequence: number } | undefined {
  const parts = cursor.split('/');

  if (
    parts.length !== 3 ||
    !uuid.test(parts[0]) ||
    !uuid.test(parts[1]) ||
    !/^\d{1,16}$/.test(parts[2])
  ) {
    return;
  }

  const sequence = Number(parts[2]);

  if (!Number.isSafeInteger(sequence)) return;

  return {
    groupId: parts[0].toLowerCase(),
    generation: parts[1].toLowerCase(),
    sequence
  };
}

/** Every message the server can send over the socket. */
export type ServerFrame =
   { type: 'authenticated' | 'heartbeat' }
  | { type: 'subscribed'; groupId: string; revision: string }
  | { type: 'unsubscribed'; groupId: string }
  | { type: 'error'; code: string }
  | { type: 'resync_required'; groupId: string; cursor: string; code: string }
  | { type: 'ready'; groupId: string; cursor: string }
  | { type: 'event'; groupId: string; cursor: string; id: string; kind: string };

/** Validate network frames before they reach state changes or snapshot callbacks. */
export function serverFrame(body: string): ServerFrame {
  if (body.length > 8192) throw new Error('INVALID_SERVER_FRAME');
  const value = JSON.parse(body);

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_SERVER_FRAME');
  }

  if (value.type === 'authenticated' || value.type === 'heartbeat') {
    return { type: value.type };
  }

  if (
    value.type === 'error' &&
    typeof value.code === 'string' &&
    value.code.length <= 80
  ) {
    return value;
  }

  if (typeof value.groupId !== 'string' || !uuid.test(value.groupId)) {
    throw new Error('INVALID_SERVER_FRAME');
  }

  value.groupId = value.groupId.toLowerCase();

  if (
    value.type === 'subscribed' &&
    typeof value.revision === 'string' &&
    /^\d+$/.test(value.revision)
  ) {
    return value;
  }

  if (value.type === 'unsubscribed') return value;
  const cursor = typeof value.cursor === 'string' ? parseCursor(value.cursor) : undefined;

  if (!cursor || cursor.groupId !== value.groupId) {
    throw new Error('INVALID_SERVER_FRAME');
  }

  if (value.type === 'ready') return value;
  if (value.type === 'resync_required' && typeof value.code === 'string') return value;

  if (
    value.type === 'event' &&
    typeof value.id === 'string' &&
    uuid.test(value.id) &&
    ['membership.changed', 'share.stopped', 'chat.changed', 'snapshot.changed'].includes(value.kind)
  ) {
    return value;
  }

  throw new Error('INVALID_SERVER_FRAME');
}
