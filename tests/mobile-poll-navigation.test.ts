import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPollTarget,
  isValidPollTarget,
  shouldClearSelectedGroup,
} from '../apps/mobile/features/auth/pollNavigation.js';

describe('mobile poll inbox navigation policy', () => {
  const groupId = randomUUID();
  const otherGroupId = randomUUID();
  const pollId = randomUUID();

  it('validates both groupId and pollId UUIDs before creating a target', () => {
    expect(isValidPollTarget(groupId, pollId)).toBe(true);
    expect(isValidPollTarget('bad', pollId)).toBe(false);
    expect(isValidPollTarget(groupId, 'bad')).toBe(false);
    expect(createPollTarget('bad', pollId, 0)).toBeUndefined();
    expect(createPollTarget(groupId, 'bad', 0)).toBeUndefined();
  });

  it('increments requestId so reopening the same poll notification triggers again', () => {
    const first = createPollTarget(groupId, pollId, 0);
    const second = createPollTarget(groupId, pollId, first!.requestId);
    expect(first).toEqual({ groupId, pollId, requestId: 1 });
    expect(second).toEqual({ groupId, pollId, requestId: 2 });
  });

  it('keeps a pending poll target alive while loadGroups is refreshing a missing group', () => {
    // Regression: tapping "Open poll" before the circle is loaded must not clear the target mid-refresh.
    expect(
      shouldClearSelectedGroup({
        selectedId: groupId,
        found: false,
        refreshing: true,
        pendingPollGroupId: groupId,
      }),
    ).toBe(false);

    // Once the refresh finishes and the group appears, selection stays intact.
    expect(
      shouldClearSelectedGroup({
        selectedId: groupId,
        found: true,
        refreshing: false,
        pendingPollGroupId: groupId,
      }),
    ).toBe(false);
  });

  it('clears the target once refresh finishes if the group is still absent', () => {
    expect(
      shouldClearSelectedGroup({
        selectedId: groupId,
        found: false,
        refreshing: false,
        pendingPollGroupId: groupId,
      }),
    ).toBe(true);
  });

  it('clears an ordinary or mismatched missing selection even while busy', () => {
    expect(
      shouldClearSelectedGroup({
        selectedId: groupId,
        found: false,
        refreshing: true,
        pendingPollGroupId: undefined,
      }),
    ).toBe(true);

    expect(
      shouldClearSelectedGroup({
        selectedId: groupId,
        found: false,
        refreshing: true,
        pendingPollGroupId: otherGroupId,
      }),
    ).toBe(true);
  });
});

it('a target without a poll opens the chat', () => {
  const group = '11111111-1111-4111-8111-111111111111';

  expect(createPollTarget(group, undefined, 4)).toEqual({ groupId: group, pollId: undefined, requestId: 5 });
});
