import { expect, it } from 'vitest';
import { geographicMarkersFor, markerFeatures } from '../packages/location-ui/geographic';
import type { Snapshot } from '../packages/location-ui/model';

const snapshot: Snapshot = {
  shares: [{ id: 'share', userId: 'member', endsAt: new Date(60000).toISOString(),
    latestPointExpiresAt: new Date(10000).toISOString(), latestPoint: { latitude: -33.86, longitude: 151.21 } }],
  pins: [{ id: 'pin', userId: 'owner', expiresAt: new Date(120000).toISOString(),
    position: { latitude: 51.5, longitude: -0.12, label: 'Meeting place' } }],
};

it('keeps worldwide coordinates in longitude/latitude order without clipping to the demo park', () => {
  const markers = geographicMarkersFor(snapshot, 1000, { member: 'Test member' });
  expect(markers).toHaveLength(2);
  expect(markers[0]).toMatchObject({ label: 'Test member', latitude: -33.86, longitude: 151.21 });
  expect(markerFeatures(markers).features[0].geometry.coordinates).toEqual([151.21, -33.86]);
});

it('expires points and shares independently while preserving independent pins', () => {
  expect(geographicMarkersFor(snapshot, 10000).map(marker => marker.key)).toEqual(['pin']);
  expect(geographicMarkersFor({ ...snapshot, shares: [] }, 1000).map(marker => marker.key)).toEqual(['pin']);
  expect(geographicMarkersFor(snapshot, 120000)).toEqual([]);
});

it('rejects invalid coordinates and points whose expiry cannot be verified', () => {
  const share = snapshot.shares[0];
  for (const latestPoint of [{ latitude: NaN, longitude: 1 }, { latitude: 91, longitude: 2 },
    { latitude: 5, longitude: 181 }]) {
    expect(geographicMarkersFor({ shares: [{ ...share, latestPoint }], pins: [] }, 0)).toEqual([]);
  }
  expect(geographicMarkersFor({ shares: [{ ...share, latestPointExpiresAt: undefined }], pins: [] }, 0)).toEqual([]);
});
