import { expect, it, vi } from 'vitest';
import { readyNote } from '../packages/groups-ui/RosterForm';
import { reportText } from '../packages/groups-ui/Report';
import { daysLeft } from '../packages/member-ui/deletion';
import { markAllRead, type InboxItem } from '../packages/notifications/inbox';

const item = (id: string, read: boolean): InboxItem => ({
  id, read, kind: 'x', title: id, createdAt: '2026-12-29T00:00:00Z',
});

it('marks only unread notifications and keeps what succeeded before a failure', async () => {
  const mark = vi.fn(async (id: string) => {
    if (id === 'c') throw new Error('offline');
  });
  const done = vi.fn();

  await expect(markAllRead([item('a', true), item('b', false), item('c', false)], mark, done)).rejects.toThrow();
  expect(mark.mock.calls.map(call => call[0])).toEqual(['b', 'c']);
  expect(done.mock.calls.map(call => call[0])).toEqual(['b']);
});

it('counts days left, students ready and builds the report text', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');

  expect(daysLeft('2027-01-03T00:00:00Z', now)).toBe(5);
  expect(daysLeft('2026-12-01T00:00:00Z', now)).toBe(0);
  expect(readyNote('a@example.org\nb@example.org')).toBe('2 students ready');
  expect(readyNote('not an email')).toBe('');
  expect(reportText('Something else', ' ')).toBe('Something else');
  expect(reportText('May be under age', 'x'.repeat(2000))).toHaveLength(1000);
});
