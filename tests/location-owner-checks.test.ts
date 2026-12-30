import { expect, it, vi } from 'vitest';
import { checkLocationOwners } from '../services/location/src/owner-checks.js';

it('checks 17 synthetic owners in bounded parallel batches and preserves each result', async () => {
  const owners = Array.from({ length: 17 }, (_, index) => 'synthetic-owner-' + index);
  const release: (() => void)[] = [];
  let active = 0;
  let peak = 0;
  const check = vi.fn(async (owner: string) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise<void>(resolve => release.push(resolve));
    active--;
    return { allowed: owner !== owners[2], role: owner === owners[0] ? 2 : 1 };
  });
  const pending = checkLocationOwners(owners, check);
  expect(check).toHaveBeenCalledTimes(8);
  expect(peak).toBe(8);
  // A slow first owner prevents a second batch, even if its seven peers finished.
  release.slice(1, 8).forEach(done => done());
  await new Promise(resolve => setImmediate(resolve));
  expect(check).toHaveBeenCalledTimes(8);
  release[0]();
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(16));
  release.slice(8, 16).forEach(done => done());
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(17));
  release[16]();
  const checked = await pending;
  expect([...checked.keys()]).toEqual(owners);
  expect(checked.get(owners[0])).toEqual({ allowed: true, role: 2 });
  expect(checked.get(owners[2])).toEqual({ allowed: false, role: 1 });
  expect(peak).toBe(8);
  expect(active).toBe(0);
});

it('refuses partial results and starts no later batch after a dependency failure', async () => {
  const check = vi.fn(async (owner: string) => {
    if (owner === 'synthetic-3') throw Error('Synthetic Groups unavailable');
    return true;
  });
  await expect(checkLocationOwners(Array.from({ length: 12 }, (_, i) => 'synthetic-' + i), check))
    .rejects.toThrow('Synthetic Groups unavailable');
  expect(check).toHaveBeenCalledTimes(8);
});

it('does no dependency work for a circle with no stored locations', async () => {
  const check = vi.fn();
  expect(await checkLocationOwners([], check)).toEqual(new Map());
  expect(check).not.toHaveBeenCalled();
});
