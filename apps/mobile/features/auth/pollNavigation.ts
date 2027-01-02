export type PollTarget = { groupId: string; pollId?: string; requestId: number };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Check that both group and poll IDs are valid UUIDs before navigating. */
export function isValidPollTarget(groupId: string, pollId: string): boolean {
  return uuid.test(groupId) && uuid.test(pollId);
}

/** Build the next poll (or, without a poll, chat) target; a fresh requestId lets it reopen. */
export function createPollTarget(
  groupId: string,
  pollId: string | undefined,
  previousRequestId: number,
): PollTarget | undefined {
  if (!isValidPollTarget(groupId, pollId ?? groupId)) return undefined;
  return { groupId, pollId, requestId: previousRequestId + 1 };
}

/**
 * Keep a pending poll target alive while a group refresh is still running,
 * then clear it once the refresh finishes if the group is still absent.
 */
export function shouldClearSelectedGroup(params: {
  selectedId?: string;
  found: boolean;
  refreshing: boolean;
  pendingPollGroupId?: string;
}): boolean {
  if (!params.selectedId || params.found) return false;
  if (params.refreshing && params.pendingPollGroupId === params.selectedId) return false;
  return true;
}
