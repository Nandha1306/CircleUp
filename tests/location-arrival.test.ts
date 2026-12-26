import { expect, it } from 'vitest';
import {
  haversineDistanceMeters,
  isQualifyingArrival,
} from '../services/location/src/arrival-alert.js';
import { locationArrivalEvent } from '../packages/events/contract.js';

const point = { latitude: 0, longitude: 0, capturedAt: '2026-12-25T00:00:00.000Z' };

it('accepts inclusive freshness and accuracy boundaries but rejects old, future, missing, or inaccurate fixes', () => {
  const now = Date.parse(point.capturedAt) + 60_000;

  expect(isQualifyingArrival({ ...point, accuracyMeters: 50 }, point, now)).toBe(true);
  expect(isQualifyingArrival({ ...point, accuracyMeters: 50.01 }, point, now)).toBe(false);
  expect(isQualifyingArrival(point, point, now)).toBe(false);
  expect(isQualifyingArrival({ ...point, accuracyMeters: 1 }, point, now + 1)).toBe(false);
  expect(
    isQualifyingArrival(
      { ...point, capturedAt: new Date(now - 60_001).toISOString(), accuracyMeters: 0 },
      point,
      now,
    ),
  ).toBe(false);
});

it('uses the inclusive 100m distance-plus-accuracy boundary', () => {
  const radius = 6_371_008.8;
  const longitude = (2 * Math.asin(Math.sin(100 / (2 * radius))) * 180) / Math.PI;
  const destination = { latitude: 0, longitude };
  const distance = haversineDistanceMeters(point, destination);

  expect(distance).toBeCloseTo(100, 8);
  expect(
    isQualifyingArrival(
      { ...point, accuracyMeters: 0 },
      destination,
      Date.parse(point.capturedAt),
    ),
  ).toBe(true);
  expect(
    isQualifyingArrival(
      { ...point, accuracyMeters: 0.01 },
      destination,
      Date.parse(point.capturedAt),
    ),
  ).toBe(false);
});

it('accepts only metadata-only Location arrival events', () => {
  const example = {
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

  expect(locationArrivalEvent(example)).toEqual(example);
  expect(() =>
    locationArrivalEvent({
      ...example,
      data: { ...example.data, latitude: 12.97 },
    }),
  ).toThrow('INVALID_EVENT');
  expect(() =>
    locationArrivalEvent({ ...example, subject: '00000000-0000-4000-8000-000000000126' }),
  ).toThrow('INVALID_EVENT');
});
