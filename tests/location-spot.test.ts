import { expect, it, vi } from 'vitest';
import { readSpot } from '../packages/location-ui/spot';
import type { LocationBridge } from '../packages/location-ui/sharing';

const point = { latitude: 1, longitude: 2, timestamp: 3 };

const bridge = (allowed: boolean) =>
  ({
    available: async () => true,
    permission: async () => allowed,
    requestPermission: async () => allowed,
    start: async (_background, onPoint) => void onPoint(point),
    stop: vi.fn(async () => {}),
  }) satisfies LocationBridge;

it('takes one position and stops collecting', async () => {
  const device = bridge(true);

  await expect(readSpot(device)).resolves.toEqual(point);
  expect(device.stop).toHaveBeenCalledOnce();
});

it('collects nothing without permission', async () => {
  const device = bridge(false);

  await expect(readSpot(device)).rejects.toThrow('permission');
  expect(device.stop).not.toHaveBeenCalled();
});
