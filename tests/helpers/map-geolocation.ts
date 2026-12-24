import type { BrowserContext, Page } from 'playwright-core';

export type MapFixturePoint = { latitude: number; longitude: number };

export async function installMapGeolocation(context: BrowserContext) {
  await context.addInitScript(() => {
    type Watch = { success: PositionCallback; failure?: PositionErrorCallback };
    type FixtureGlobal = typeof globalThis & {
      __circleUpMapWatches?: Map<number, Watch>;
      __circleUpNextMapWatch?: number;
    };

    const fixture = globalThis as FixtureGlobal;
    const realGeolocation = navigator.geolocation;
    const currentPosition = realGeolocation.getCurrentPosition.bind(realGeolocation);
    const watches = new Map<number, Watch>();
    let nextWatch = 1;
    fixture.__circleUpMapWatches = watches;
    fixture.__circleUpNextMapWatch = nextWatch;

    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: currentPosition,
        watchPosition(success: PositionCallback, failure?: PositionErrorCallback, options?: PositionOptions) {
          const id = nextWatch++;
          watches.set(id, { success, failure });
          fixture.__circleUpNextMapWatch = nextWatch;
          currentPosition(position => {
            if (watches.has(id)) watches.get(id)?.success(position);
          }, error => {
            if (watches.has(id)) watches.get(id)?.failure?.(error);
          }, options);
          return id;
        },
        clearWatch(id: number) {
          watches.delete(id);
        },
      } satisfies Geolocation,
    });

    Object.defineProperty(globalThis, '__circleUpEmitMapFixturePoint', {
      configurable: true,
      value: (point: MapFixturePoint) => {
        const position = {
          coords: {
            latitude: point.latitude,
            longitude: point.longitude,
            accuracy: 1,
            altitude: null,
            altitudeAccuracy: null,
            heading: null,
            speed: null,
          },
          timestamp: Date.now(),
        } as GeolocationPosition;
        for (const [id, watch] of watches) {
          if (watches.has(id)) watch.success(position);
        }
      },
    });
  });
}

export async function emitMapFixturePoint(page: Page, point: MapFixturePoint) {
  await page.evaluate(value => {
    const fixture = globalThis as typeof globalThis & {
      __circleUpEmitMapFixturePoint?: (position: MapFixturePoint) => void;
    };
    fixture.__circleUpEmitMapFixturePoint?.(value);
  }, point);
}
