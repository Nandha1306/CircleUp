import type { Page } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';
import { createMapStopTrace } from './helpers/map-stop-trace';

afterEach(() => vi.restoreAllMocks());

it('correlates stop, invalidation, snapshot and rendered counts without retaining private payloads', async () => {
  let now = 10000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const on = vi.fn();
  const exposeBinding = vi.fn();
  const page = { on, exposeBinding, evaluate: vi.fn() } as unknown as Page;
  const trace = createMapStopTrace();
  await trace.attach(page, 'guest');
  const response = on.mock.calls.find(([name]) => name === 'response')![1];
  const websocket = on.mock.calls.find(([name]) => name === 'websocket')![1];
  const render = exposeBinding.mock.calls[0][1];
  const socketOn = vi.fn();
  websocket({ on: socketOn });
  const frame = socketOn.mock.calls[0][1];

  // Noise before the stop action must not enter this bounded timeline.
  render({}, { markers: 3, pins: 1 });
  await trace.start('private-owner');
  now += 10;
  response({
    request: () => ({ method: () => 'DELETE' }),
    url: () => 'https://localhost/v1/groups/private-group/location/shares/private-share',
    status: () => 204,
  });
  now += 20;
  frame({ payload: JSON.stringify({
    type: 'event', kind: 'snapshot.changed', groupId: 'private-group', cursor: 'private-cursor',
  }) });
  response({
    request: () => ({ method: () => 'GET', headers: () => ({ authorization: 'Bearer private-token' }) }),
    url: () => 'https://localhost/v1/groups/private-group/location',
    status: () => 200,
    json: async () => ({
      shares: [{ userId: 'private-guest', latestPoint: { latitude: 1.234567, longitude: 2.345678 } }],
      pins: [{ id: 'private-pin' }],
    }),
  });
  now += 15;
  render({}, { markers: 2, pins: 1 });
  const entries = await trace.snapshot();
  expect(entries).toEqual([
    { ms: 10, viewer: 'guest', type: 'stop-response', status: 204 },
    { ms: 30, viewer: 'guest', type: 'wss', frame: 'event', kind: 'snapshot.changed' },
    { ms: 30, viewer: 'guest', type: 'snapshot-headers', status: 200, conditional: false },
    { ms: 45, viewer: 'guest', type: 'render', markers: 2, pins: 1 },
    { ms: 45, viewer: 'guest', type: 'snapshot-body', shares: 1, pins: 1, ownerPresent: false, points: 1 },
  ]);
  expect(JSON.stringify(entries)).not.toMatch(/private-|1\.234567|2\.345678|Bearer/);
});

it('records conditional snapshot status without attempting to parse a 304 body', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(10000);
  const on = vi.fn();
  const page = { on, exposeBinding: vi.fn(), evaluate: vi.fn() } as unknown as Page;
  const trace = createMapStopTrace();
  await trace.attach(page, 'guest');
  await trace.start('owner');
  const json = vi.fn();
  on.mock.calls.find(([name]) => name === 'response')![1]({
    request: () => ({ method: () => 'GET', headers: () => ({ 'if-none-match': 'private-validator' }) }),
    url: () => 'https://localhost/v1/groups/group/location', status: () => 304, json,
  });
  expect(await trace.snapshot()).toEqual([
    { ms: 0, viewer: 'guest', type: 'snapshot-headers', status: 304, conditional: true },
  ]);
  expect(json).not.toHaveBeenCalled();
});
