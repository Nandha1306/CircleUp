import { expect, it } from 'vitest';
import { localRuntimeConfig } from '../scripts/local/runtime-config';

it('preserves the documented local runtime defaults', () => {
  expect(localRuntimeConfig({})).toEqual({
    projectName: 'circleup-local-app',
    portOffset: 0,
    ports: {
      events: 8110,
      member: 5173,
      admin: 5174,
      dashboard: 5175,
      gateway: 18444,
      webhook: 18445,
      postgres: 35434,
      valkey: 36380,
      livekitHttp: 7880,
      livekitTcp: 7881,
      livekitUdp: 7882,
    },
  });
});

it('derives a separate named project and port profile', () => {
  const config = localRuntimeConfig({
    CIRCLEUP_LOCAL_PROJECT_NAME: 'circleup-acceptance',
    CIRCLEUP_LOCAL_PORT_OFFSET: '20000',
  });

  expect(config.projectName).toBe('circleup-acceptance');
  expect(config.ports.member).toBe(25173);
  expect(config.ports.dashboard).toBe(25175);
  expect(config.ports.gateway).toBe(38444);
  expect(config.ports.postgres).toBe(55434);
  expect(config.ports.livekitUdp).toBe(27882);
  expect(new Set(Object.values(config.ports)).size).toBe(Object.keys(config.ports).length);
});

it('rejects invalid project names and out-of-range port offsets', () => {
  expect(() => localRuntimeConfig({ CIRCLEUP_LOCAL_PROJECT_NAME: 'CircleUp' }))
    .toThrow('CIRCLEUP_LOCAL_PROJECT_NAME');
  expect(() => localRuntimeConfig({ CIRCLEUP_LOCAL_PORT_OFFSET: '-1' }))
    .toThrow('non-negative integer');
  expect(() => localRuntimeConfig({ CIRCLEUP_LOCAL_PORT_OFFSET: '29156' }))
    .toThrow('between 0 and 29155');
});
