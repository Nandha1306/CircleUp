import { it, expect } from 'vitest';
import { markersFor, places, inside } from '../packages/location-ui/model';
it('clears revoked points without dropping independent pins', () => {
  const endsAt = new Date(5000).toISOString();
  const shares = [{ id: 'a', userId: '1', endsAt, latestPoint: places[0] }];
  const pins = [
    {
      id: 'b',
      userId: '2',
      expiresAt: new Date(8000).toISOString(),
      position: places[2],
    },
  ];
  expect(markersFor({ shares, pins }, 0).filter(inside)).toHaveLength(2);
  expect(markersFor({ shares: [], pins }, 1).map((m) => m.key)).toEqual(['b']);
  expect(markersFor({ shares, pins }, 5000).map((m) => m.key)).toEqual(['b']);
  expect(markersFor({ shares, pins }, 8000)).toEqual([]);
  // The point deadline is independent of the still-active share and a pin's lifetime.
  const expiringPoint = [{ ...shares[0], latestPointExpiresAt: new Date(1000).toISOString() }];
  expect(markersFor({ shares: expiringPoint, pins }, 999)).toHaveLength(2);
  expect(markersFor({ shares: expiringPoint, pins }, 1000).map(marker => marker.key)).toEqual(['b']);
  expect(
    markersFor(
      { shares: [{ ...shares[0], latestPoint: undefined }], pins: [] },
      1,
    ),
  ).toEqual([]);
});
