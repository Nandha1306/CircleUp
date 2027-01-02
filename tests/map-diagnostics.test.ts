import { runInNewContext } from 'node:vm';
import type { Page } from 'playwright-core';
import { afterEach, expect, it, vi } from 'vitest';
import { createMapDiagnostics, mapDiagnosticPlugin } from './helpers/map-diagnostics';

afterEach(() => vi.unstubAllGlobals());

it('observes WebGL release after map removal without querying missing tile managers', () => {
  const listeners = new Map<string, () => void>();
  const canvas = {
    width: 960,
    height: 320,
    addEventListener: (name: string, listener: () => void) => listeners.set(name, listener),
  };
  let style: object | undefined = {};
  const areTilesLoaded = vi.fn(() => {
    if (!style) throw new TypeError('Cannot convert undefined or null to object');
    return true;
  });
  const report = vi.fn();
  const instance = {
    getCanvas: () => canvas,
    getStyle: () => style,
    loaded: () => Boolean(style),
    isStyleLoaded: () => Boolean(style),
    areTilesLoaded,
    isMoving: () => false,
    on: vi.fn(),
  };
  const plugin = mapDiagnosticPlugin();
  const transform = plugin.transform;
  if (typeof transform !== 'function') throw new Error('Expected a callable diagnostic transform');
  const transformed = transform.call(
    {} as never,
    'map.current = instance;',
    '/packages/browser/GeographicMap.tsx',
    {} as never,
  );
  if (typeof transformed !== 'string') throw new Error('Expected injected observer source');
  runInNewContext(transformed, { instance, map: {}, window: { __circleUpMapDiagnostic: report } });
  expect(areTilesLoaded).toHaveBeenCalledTimes(1);

  // MapLibre clears the style before dispatching the canvas context-loss event.
  style = undefined;
  expect(() => listeners.get('webglcontextlost')!()).not.toThrow();
  expect(areTilesLoaded).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({
    event: 'webglcontextlost', styleLoaded: false, tilesLoaded: false,
  }));

  style = {};
  listeners.get('webglcontextrestored')!();
  expect(areTilesLoaded).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ tilesLoaded: true }));
});

it('snapshots a removed map immediately and continues inspecting the other viewer', async () => {
  const querySelector = vi.fn(() => null);
  vi.stubGlobal('document', { querySelector });
  const evaluate = vi.fn(async (inspect: () => unknown) => inspect());
  const locator = vi.fn(() => { throw new Error('Diagnostics must not wait on an absent map'); });
  const page = {
    exposeBinding: vi.fn(), on: vi.fn(), evaluate, locator,
  } as unknown as Page;
  const diagnostics = createMapDiagnostics();
  await diagnostics.attach(page, 'owner');
  await diagnostics.attach(page, 'guest');

  expect((await diagnostics.snapshot()).ui).toEqual({
    owner: { mapSectionPresent: false }, guest: { mapSectionPresent: false },
  });
  expect(evaluate).toHaveBeenCalledTimes(2);
  expect(querySelector).toHaveBeenCalledTimes(2);
  expect(locator).not.toHaveBeenCalled();
});
