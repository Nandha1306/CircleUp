import { describe, expect, it } from 'vitest';
import { markerBounds } from '../apps/mobile/map-bounds';
import { geographicMarkersFor, markerFeatures } from '../packages/location-ui/geographic';
import { snapshotForGroup } from '../packages/location-ui/snapshot-scope';

describe('native map coordinates', () => {
  it('drops the previous circle snapshot while switching circles', () => {
    const snapshot = { shares: [], pins: [] };
    expect(snapshotForGroup('a', 'a', snapshot)).toBe(snapshot);
    expect(snapshotForGroup('b', 'a', snapshot)).toBeUndefined();
    expect(snapshotForGroup(undefined, undefined, snapshot)).toBeUndefined();
  });
  it('fits valid geographic positions in west, south, east, north order', () => {
    const base = { x: 0, y: 0, pin: false, label: 'Member' };
    expect(markerBounds([
      { ...base, key: 'a', longitude: 12, latitude: 30 },
      { ...base, key: 'b', longitude: 15, latitude: 28 },
      { ...base, key: 'invalid', longitude: 500, latitude: 10 },
      { ...base, key: 'demo' },
    ])).toEqual([12, 28, 15, 30]);
    expect(markerBounds([{ ...base, key: 'demo' }])).toBeUndefined();
  });

  it('builds source data only from current authorized snapshot positions', () => {
    const now = Date.parse('2026-12-31T00:00:00Z');
    const future = new Date(now + 60_000).toISOString();
    const past = new Date(now - 1).toISOString();
    const markers = geographicMarkersFor({
      shares: [
        { id: 'expired', userId: 'a', endsAt: future, latestPointExpiresAt: past,
          latestPoint: { latitude: 10, longitude: 20 } },
        { id: 'current', userId: 'b', endsAt: future, latestPointExpiresAt: future,
          latestPoint: { latitude: 11, longitude: 21 } },
      ],
      pins: [{ id: 'old-pin', userId: 'a', expiresAt: past, position: { latitude: 12, longitude: 22 } }],
    }, now);
    expect(markerFeatures(markers).features.map(feature => feature.id)).toEqual(['current']);
    expect(markerFeatures(markers).features[0].geometry.coordinates).toEqual([21, 11]);
  });
});
