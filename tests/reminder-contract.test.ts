import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { receiveAnnouncement, receiveReminder } from '../services/notifications/src/announcements.js';
import { validate } from '../services/notifications/src/stream.js';

it('validates the approved reminder and rejects extra data before roster access', async () => {
  const groupId = randomUUID();
  const reminder = {
    id: randomUUID(), type: 'event.reminder_due', version: 1, source: 'events',
    occurredAt: '2026-12-24T06:15:00.000Z', subject: groupId, requestId: randomUUID(),
    data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
  };
  const roster = vi.fn(async () => []);
  expect(validate(reminder)).toBe(true);
  await expect(receiveReminder({
    ...reminder, data: { ...reminder.data, recipientIds: [randomUUID()] },
  }, roster)).rejects.toThrow();
  await expect(receiveAnnouncement(reminder, roster)).rejects.toThrow();
  await expect(receiveReminder({ ...reminder, type: 'event.announce_requested' }, roster)).rejects.toThrow();
  expect(roster).not.toHaveBeenCalled();
});
