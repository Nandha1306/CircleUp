import type { Snapshot } from './model';

/** Never display a snapshot received for a different circle while switching circles. */
export function snapshotForGroup(
  groupId: string | undefined,
  snapshotGroupId: string | undefined,
  snapshot: Snapshot | undefined,
): Snapshot | undefined {
  return groupId && groupId === snapshotGroupId ? snapshot : undefined;
}
