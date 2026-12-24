import { expect, it } from 'vitest';
import { MapReadiness, type MapLoadState } from '../apps/web/map-readiness';

function fakeMap(): MapLoadState & { complete: boolean; moving: boolean; tiles: boolean } {
  return {
    complete: false,
    moving: false,
    tiles: false,
    loaded() { return this.complete; },
    areTilesLoaded() { return this.tiles; },
    isMoving() { return this.moving; },
  };
}

it('renders the installed style while tiles remain pending, then marks only a complete viewport ready', () => {
  const map = fakeMap();
  const readiness = new MapReadiness();
  expect(readiness.render(map)).toEqual({ rendererReady: false, tilesReady: false });

  readiness.styleLoad();
  expect(readiness.current()).toEqual({ rendererReady: false, tilesReady: false });
  expect(readiness.render(map)).toEqual({ rendererReady: true, tilesReady: false });

  map.complete = true;
  map.tiles = false;
  expect(readiness.render(map).tilesReady).toBe(false);
  map.tiles = true;
  expect(readiness.render(map).tilesReady).toBe(true);
});

it('resets viewport readiness during movement and does not accept failed resources as complete', () => {
  const map = fakeMap();
  map.complete = true;
  map.tiles = true;
  const readiness = new MapReadiness();
  readiness.styleLoad();
  expect(readiness.render(map).tilesReady).toBe(true);

  readiness.moveStart();
  map.moving = true;
  expect(readiness.render(map).tilesReady).toBe(false);
  map.moving = false;
  expect(readiness.render(map).tilesReady).toBe(true);

  readiness.error();
  expect(readiness.render(map).tilesReady).toBe(false);
  readiness.styleLoading();
  expect(readiness.render(map)).toEqual({ rendererReady: false, tilesReady: false });
});
