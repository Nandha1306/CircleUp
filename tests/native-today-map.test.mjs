import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ map: vi.fn(), pill: vi.fn() }));
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  View: ({ children }) => React.createElement('div', null, children),
  Text: ({ children }) => React.createElement('span', null, children),
  ImageBackground: ({ children }) => React.createElement('div', null, children),
  StyleSheet: { create: styles => styles },
}));
vi.mock('../apps/mobile/Park', () => ({ Park: props => { mocks.map(props); return null; } }));
vi.mock('../apps/mobile/features/shell/phoneUi', () => ({
  colours: { border: '#ddd', navy: '#123', muted: '#456' },
  Pill: props => { mocks.pill(props); return null; },
}));
vi.mock('../packages/groups-ui/useToday', () => ({
  useToday: () => ({ upcoming: [], recentChat: [], loading: false }),
}));
import { Today } from '../apps/mobile/features/shell/Today';

const props = {
  groupId: 'circle', session: { identity: { userId: 'me' } }, origin: '',
  availability: { location: true, events: false, expenses: false, chat: false },
  names: { me: 'You' }, open: vi.fn(),
};

afterEach(() => vi.clearAllMocks());

it('only draws current positions from the provided ordinary-circle snapshot', () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();
  renderToStaticMarkup(React.createElement(Today, { ...props, locationPreview: {
    shares: [
      { id: 'current', userId: 'me', endsAt: future, latestPointExpiresAt: future, latestPoint: { latitude: 10, longitude: 20 } },
      { id: 'expired', userId: 'me', endsAt: future, latestPointExpiresAt: past, latestPoint: { latitude: 11, longitude: 21 } },
    ], pins: [],
  } }));
  const map = mocks.map.mock.calls[0][0];
  expect(map.mode).toBe('real');
  expect(map.compact).toBe(true);
  expect(map.markers.map(marker => [marker.key, marker.label])).toEqual([['current', 'You']]);
  mocks.pill.mock.calls.find(([pill]) => pill.label === 'Open full map')[0].press();
  expect(props.open).toHaveBeenCalledWith('Map');
});

it('omits the map when unavailable, disabled, or for a school', () => {
  const snapshot = { school: true, shares: [], pins: [] };
  for (const options of [
    {},
    { locationPreview: snapshot },
    { locationPreview: { shares: [], pins: [] }, availability: { ...props.availability, location: false } },
  ]) renderToStaticMarkup(React.createElement(Today, { ...props, ...options }));
  expect(mocks.map).not.toHaveBeenCalled();
});
