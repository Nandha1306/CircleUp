import { expect, it, vi } from 'vitest';
import type { LocationArrivalEvent } from '../packages/events/contract.js';
import { fanoutArrivalEvent } from '../services/notifications/src/arrival.js';

const event: LocationArrivalEvent = {
  id: '00000000-0000-4000-8000-000000000122',
  type: 'location.arrival',
  version: 1,
  source: 'location',
  occurredAt: '2027-01-15T12:00:00Z',
  subject: '00000000-0000-4000-8000-000000000122',
  requestId: 'test-request',
  data: {
    groupId: '00000000-0000-4000-8000-000000000123',
    shareId: '00000000-0000-4000-8000-000000000124',
    alertId: '00000000-0000-4000-8000-000000000122',
    arrivedUserId: '00000000-0000-4000-8000-000000000125',
  },
};

it('deduplicates recipients, excludes the arriving member, honors mute, and rechecks before insertion', async () => {
  const active = '00000000-0000-4000-8000-000000000126';
  const muted = '00000000-0000-4000-8000-000000000127';
  const removed = '00000000-0000-4000-8000-000000000128';
  const suspended = '00000000-0000-4000-8000-000000000129';
  const eligible = vi.fn(async () => [
    event.data.arrivedUserId,
    active,
    muted,
    removed,
    suspended,
    active,
  ]);
  const isCurrent = vi.fn(async (_value: LocationArrivalEvent, recipient: string) =>
    recipient === event.data.arrivedUserId || recipient === active || recipient === muted,
  );
  const isMuted = vi.fn(async (_group: string, recipient: string) => recipient === muted);
  const inserted: string[] = [];
  const insertInbox = vi.fn(async (recipient: string) => {
    inserted.push(recipient);
    return true;
  });

  const count = await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: eligible,
    isCurrent,
    isMuted,
    insertInbox,
  });

  expect(count).toBe(1);
  expect(eligible).toHaveBeenCalledWith(event.data.groupId, event.data.arrivedUserId);
  expect(isMuted).toHaveBeenCalledWith(event.data.groupId, active);
  expect(insertInbox).toHaveBeenCalledOnce();
  expect(insertInbox).toHaveBeenCalledWith(active, expect.objectContaining({ id: event.id }));
  expect(inserted).toEqual([active]);
  expect(isCurrent).toHaveBeenCalledTimes(7);
});

it('fails closed when the mandatory live eligibility check rejects an inbox recipient', async () => {
  const insertInbox = vi.fn(async () => false);

  await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: async () => [
      event.data.arrivedUserId,
      '00000000-0000-4000-8000-000000000126',
    ],
    isCurrent: async (_value, recipient) => recipient === event.data.arrivedUserId,
    isMuted: async () => false,
    insertInbox,
  });

  expect(insertInbox).not.toHaveBeenCalled();
});

it('counts only inbox rows newly inserted by the adapter', async () => {
  const recipient = '00000000-0000-4000-8000-000000000126';
  const insertInbox = vi.fn(async () => false);

  const inserted = await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: async () => [event.data.arrivedUserId, recipient],
    isCurrent: async () => true,
    isMuted: async () => false,
    insertInbox,
  });

  expect(inserted).toBe(0);
  expect(insertInbox).toHaveBeenCalledOnce();
});

it('denies fanout when the arriving member remains listed but is currently suspended', async () => {
  const recipient = '00000000-0000-4000-8000-000000000126';
  const isCurrent = vi.fn(async (_value: LocationArrivalEvent, userId: string) =>
    userId !== event.data.arrivedUserId,
  );
  const insertInbox = vi.fn(async () => false);

  const inserted = await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: async () => [event.data.arrivedUserId, recipient],
    isCurrent,
    isMuted: async () => false,
    insertInbox,
  });

  expect(inserted).toBe(0);
  expect(isCurrent).toHaveBeenCalledOnce();
  expect(isCurrent).toHaveBeenCalledWith(event, event.data.arrivedUserId);
  expect(insertInbox).not.toHaveBeenCalled();
});

it('suppresses an insert if the arriving member loses eligibility during fanout', async () => {
  const recipient = '00000000-0000-4000-8000-000000000126';
  const arrivedChecks = { count: 0 };
  const isCurrent = vi.fn(async (_value: LocationArrivalEvent, userId: string) => {
    if (userId === event.data.arrivedUserId) {
      arrivedChecks.count++;
      return arrivedChecks.count === 1;
    }

    return userId === recipient;
  });
  const insertInbox = vi.fn(async () => false);

  const inserted = await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: async () => [event.data.arrivedUserId, recipient],
    isCurrent,
    isMuted: async () => false,
    insertInbox,
  });

  expect(inserted).toBe(0);
  expect(arrivedChecks.count).toBe(2);
  expect(isCurrent).toHaveBeenNthCalledWith(4, event, event.data.arrivedUserId);
  expect(insertInbox).not.toHaveBeenCalled();
});

it('suppresses an event when Groups no longer lists its arriving member as eligible', async () => {
  const isCurrent = vi.fn();

  await fanoutArrivalEvent(event, {
    listEligibleGroupMembers: async () => ['00000000-0000-4000-8000-000000000126'],
    isCurrent,
    isMuted: async () => false,
    insertInbox: async () => false,
  });

  expect(isCurrent).not.toHaveBeenCalled();
});

it('fails closed when Groups or live eligibility dependencies are unavailable', async () => {
  const recipient = '00000000-0000-4000-8000-000000000126';
  const insertInbox = vi.fn(async () => true);

  await expect(
    fanoutArrivalEvent(event, {
      listEligibleGroupMembers: async () => {
        throw new Error('Groups unavailable');
      },
      isCurrent: async () => true,
      isMuted: async () => false,
      insertInbox,
    }),
  ).rejects.toThrow('Groups unavailable');
  expect(insertInbox).not.toHaveBeenCalled();

  const isCurrent = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('Eligibility unavailable'));

  await expect(
    fanoutArrivalEvent(event, {
      listEligibleGroupMembers: async () => [event.data.arrivedUserId, recipient],
      isCurrent,
      isMuted: async () => false,
      insertInbox,
    }),
  ).rejects.toThrow('Eligibility unavailable');
  expect(insertInbox).not.toHaveBeenCalled();
});
