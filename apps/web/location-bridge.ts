import type { LocationBridge, Position } from '../../packages/location-ui/sharing';

const unavailableMessage = 'Browser location is unavailable. Use a supported browser in a secure context.';
const permissionMessage = 'Browser location permission is required.';
const readMessage = 'Browser could not read your location.';
const firstFixTimeoutMs = 10_000;

type PendingFix = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type BrowserNavigator = Navigator & {
  permissions?: Permissions;
  geolocation?: Geolocation;
};

/** Read device location in the browser only while a confirmed share is active. */
export function browserLocationBridge(onFailure: (message: string) => void): LocationBridge {
  let watcher: number | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let activeGeolocation: Geolocation | undefined;
  let generation = 0;
  let firstFix: PendingFix | undefined;
  let gotFirstFix = false;
  const refreshIntervalMs = 30_000;

  /** Location works only on a secure page in a browser that supports it. */
  const environment = () => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined' ||
        !window.isSecureContext || !navigator.geolocation) return undefined;
    return navigator as BrowserNavigator;
  };

  /** Check permission without opening the browser's question. */
  const readPermission = async () => {
    const current = environment();
    if (!current) return false;
    if (!current.permissions) return true;
    try {
      return (await current.permissions.query({ name: 'geolocation' })).state !== 'denied';
    } catch {
      return true;
    }
  };

  /** Send a fresh position even when the member stands still, before the server expires the last one. */
  const requestCurrentFix = async (onPoint: (point: Position) => Promise<void>, activeGeneration: number) => {
    const current = environment();
    if (!current || activeGeneration !== generation) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(new Error(readMessage)), firstFixTimeoutMs);
      current.geolocation!.getCurrentPosition(position => {
        if (activeGeneration !== generation) {
          finish();
          return;
        }
        const point: Position = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          timestamp: position.timestamp,
        };
        void onPoint(point).then(() => finish()).catch(error => finish(error instanceof Error ? error : new Error(readMessage)));
      }, error => finish(new Error(error.code === 1 ? permissionMessage : readMessage)), {
        enableHighAccuracy: true,
        maximumAge: 0,
      });
    });
  };

  return {
    available: async () => !!environment(),
    permission: async background => !background && await readPermission(),
    requestPermission: async background => {
      if (background) return false;
      const allowed = await readPermission();
      if (!allowed) return false;
      const current = environment();
      if (!current) return false;
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(readMessage)), firstFixTimeoutMs);
          current.geolocation!.getCurrentPosition(() => {
            clearTimeout(timer);
            resolve();
          }, error => {
            clearTimeout(timer);
            reject(new Error(error.code === 1 ? permissionMessage : readMessage));
          }, { enableHighAccuracy: true, maximumAge: 0 });
        });
        return true;
      } catch (error) {
        if (error instanceof Error) throw error;
        return false;
      }
    },
    start: async (background, onPoint) => {
      const current = environment();
      if (!current || background) throw new Error(unavailableMessage);
      if (watcher !== undefined) throw new Error('Browser location is already active.');

      const activeGeneration = ++generation;
      gotFirstFix = false;
      let resolveFirst!: () => void;
      let rejectFirst!: (error: Error) => void;
      const first = new Promise<void>((resolve, reject) => {
        resolveFirst = resolve;
        rejectFirst = reject;
      });
      void first.catch(() => {});
      const failFirst = (error: Error) => {
        const pending = firstFix;
        if (!pending) return;
        clearTimeout(pending.timer);
        firstFix = undefined;
        ++generation;
        pending.reject(error);
      };
      firstFix = {
        resolve: () => {
          const pending = firstFix;
          if (!pending) return;
          clearTimeout(pending.timer);
          firstFix = undefined;
          resolveFirst();
        },
        reject: rejectFirst,
        timer: setTimeout(() => failFirst(new Error(readMessage)), firstFixTimeoutMs),
      };

      watcher = current.geolocation!.watchPosition(position => {
        if (activeGeneration !== generation) return;
        const point: Position = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          timestamp: position.timestamp,
        };
        void Promise.resolve().then(() => {
          if (activeGeneration !== generation) return;
          return onPoint(point);
        }).then(() => {
          if (activeGeneration !== generation) return;
          if (!gotFirstFix) {
            gotFirstFix = true;
            firstFix?.resolve();
          }
        }).catch(() => {
          if (activeGeneration !== generation) return;
          if (!gotFirstFix) {
            failFirst(new Error(readMessage));
          } else {
            try { onFailure(readMessage); } catch { /* UI cleanup must not escape the browser callback. */ }
          }
        });
      }, error => {
        if (activeGeneration !== generation) return;
        if (!gotFirstFix) {
          failFirst(new Error(error.code === 1 ? permissionMessage : readMessage));
        } else {
          try { onFailure(readMessage); } catch { /* UI cleanup must not escape the browser callback. */ }
        }
      }, { enableHighAccuracy: true, maximumAge: 0 });
      activeGeolocation = current.geolocation;
      refreshTimer = setInterval(() => {
        if (activeGeneration !== generation) return;
        void requestCurrentFix(onPoint, activeGeneration).catch(error => {
          if (activeGeneration !== generation) return;
          try { onFailure(error instanceof Error ? error.message : readMessage); } catch { /* UI cleanup must not escape. */ }
        });
      }, refreshIntervalMs);

      await first;
    },
    stop: async () => {
      ++generation;
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = undefined;
      if (watcher !== undefined) activeGeolocation?.clearWatch(watcher);
      watcher = undefined;
      activeGeolocation = undefined;
      gotFirstFix = false;
      const pending = firstFix;
      if (pending) clearTimeout(pending.timer);
      pending?.reject(new Error('Browser location stopped.'));
      firstFix = undefined;
    },
  };
}
