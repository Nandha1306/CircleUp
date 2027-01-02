import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { EventItem } from '../packages/events-ui/api';

const shown = vi.hoisted(() => ({ detail: undefined as unknown, items: [] as unknown[] }));

// Server rendering runs no effects, so supply the loaded data directly.
vi.mock('../packages/events-ui/useEvents', () => ({
  useEvents: () => ({ ...shown, period: 'upcoming', changePeriod: () => {}, rsvps: [{ userId: 'u1', choice: 'yes' }], busy: false, error: '', denied: false, notice: '' }),
}));
vi.mock('../apps/web/features/CallRinging', () => ({ useCallRinging: () => ({ inCall: false }) }));

import { GroupEvents } from '../apps/web/features/GroupEvents';

const event: EventItem = {
  id: 'e1', organizerId: 'u1', version: 1, canManage: true,
  details: { title: 'Walk', startsAt: '2027-01-16T06:30:00.000Z', timeZone: 'Asia/Kolkata', place: 'Park' },
  rsvpCounts: { yes: 1, no: 0, maybe: 0 },
};

/** Render the web screen with one event open, or the list when `open` is false. */
function html(item: EventItem, open = true) {
  shown.detail = open ? item : undefined;
  shown.items = [item];

  return renderToStaticMarkup(createElement(GroupEvents, {
    session: { identity: undefined, access: async () => 'token' },
    groupId: 'g1', groupName: 'Friends', version: 0, origin: '',
    members: [{ userId: 'u1', role: 'owner', displayName: 'Asha' }],
  }));
}

it('shows Edit and Cancel only to somebody who may manage the event', () => {
  const manager = html(event);
  expect(manager).toContain('Edit event');
  expect(manager).toContain('Cancel event');
  expect(manager).toContain('RSVP Yes');
  expect(manager).toContain('<li>Yes: Asha</li>');

  const member = html({ ...event, canManage: false });
  expect(member).not.toContain('Edit event');
  expect(member).not.toContain('Cancel event');
  expect(member).toContain('Notify everyone');
});

it('labels a cancelled event and removes every action on it', () => {
  const cancelled = { ...event, cancelledAt: '2027-01-15T00:00:00.000Z' };
  const detail = html(cancelled);
  expect(detail).toContain('Cancelled');
  for (const action of ['RSVP Yes', 'Start audio call', 'Notify everyone', 'Edit event', 'Cancel event']) {
    expect(html(event)).toContain(action);
    expect(detail).not.toContain(action);
  }
  expect(html(cancelled, false)).toContain('Cancelled');
  expect(html(event, false)).not.toContain('Cancelled');
});

it('offers Upcoming and Past views only while the event list is open', () => {
  const list = html(event, false);
  expect(list).toContain('aria-label="Event period"');
  expect(list).toContain('aria-pressed="true">Upcoming</button>');
  expect(list).toContain('aria-pressed="false">Past</button>');
  expect(html(event, true)).not.toContain('Event period');
});
