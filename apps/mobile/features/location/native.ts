import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import { PermissionsAndroid, Platform } from 'react-native';
import { SharingController, type Position } from './controller';
import type { ArrivalAlertRequest } from './arrival-consent';
import { BackgroundDelivery } from './background';
import {
  createShareTransport,
  locationGateway,
  validShare,
  type Credential,
  type LocationGatewayOptions,
  type ShareChoices,
  type StoredShare,
} from './transport';

export const locationTask = 'circleup-location-share-v1';
const vaultKey = 'circleup.location.share.v1';
let memory: StoredShare | undefined;
let nativeActive = false;
let watcher: Location.LocationSubscription | undefined;
let callback: ((point: Position) => Promise<void>) | undefined;
let foregroundSending = false;
let owner: symbol | undefined;
let persistence = Promise.resolve();

/** The configured Location server address, or nothing when sharing is not enabled. */
const gatewayOptions = (): LocationGatewayOptions => ({
  development: __DEV__ === true,
  usbTest: process.env.EXPO_PUBLIC_LOCATION_USB_TEST === '1',
});

const gateway = () =>
  locationGateway(
    process.env.EXPO_PUBLIC_API_MODE,
    process.env.EXPO_PUBLIC_API_BASE_URL,
    process.env.EXPO_PUBLIC_LOCATION_INTEGRATION_READY,
    gatewayOptions(),
  );

// Serialize native storage operations. A stale task cannot overwrite the next
// share's record or erase a new consent after a delayed stop/write completes.
function storage(work: () => Promise<void>) {
  const result = persistence.then(work);
  persistence = result.catch(() => {});
  return result;
}

/** Read the saved share, preferring the copy in memory. */
async function readVault() {
  if (memory) return memory;
  const raw = await SecureStore.getItemAsync(vaultKey);

  if (!raw) return undefined;

  try {
    return JSON.parse(raw) as StoredShare;
  } catch {
    return undefined;
  }
}

/** Delete the saved share; with an id, only if it is that share. */
async function clearVault(id?: string) {
  await storage(async () => {
    const existing = await readVault();
    if (id && existing && existing.id !== id) return;
    await SecureStore.deleteItemAsync(vaultKey);
    memory = undefined;
  });
}

/** Stop the watcher and the background location task. */
async function stopNative() {
  nativeActive = false;
  callback = undefined;
  watcher?.remove();
  watcher = undefined;

  if (
    await TaskManager.isAvailableAsync() &&
    await Location.hasStartedLocationUpdatesAsync(locationTask)
  ) {
    await Location.stopLocationUpdatesAsync(locationTask);
  }
}

/** True when location (and for background sharing, notifications) is allowed. */
async function permission(background: boolean) {
  if (!(await Location.hasServicesEnabledAsync())) return false;
  if (!(await Location.getForegroundPermissionsAsync()).granted) return false;
  if (!background) return true;
  if (!(await Location.getBackgroundPermissionsAsync()).granted) return false;

  return Number(Platform.Version) < 33 ||
    await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
}

// The endpoint always comes from current application configuration, never from
// the persisted record. A configuration change stops an old background job.
const delivery = new BackgroundDelivery(
  {
    read: readVault,
    write: share =>
      storage(async () => {
        const current = await readVault();
        if (!current || current.id !== share.id) return;

        await SecureStore.setItemAsync(vaultKey, JSON.stringify(share), {
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
        });

        memory = share;
      }),
    clear: clearVault,
    permission: () => permission(true),
    stopNative,
  },
  {
    create: async () => {
      throw new Error('Background tasks cannot create shares');
    },
    point: async (share, point, signal) => {
      const endpoint = gateway();

      if (!endpoint || share.gateway !== endpoint) {
        throw new Error('Verified Location integration required');
      }

      await createShareTransport(endpoint, fetch, gatewayOptions()).point(share, point, signal);
    },
    stop: async share => {
      const endpoint = gateway();
      if (!endpoint) throw new Error('Server stop requires verified Location integration');
      await createShareTransport(endpoint, fetch, gatewayOptions()).stop(share);
    },
  },
  () => Date.now(),
  gatewayOptions(),
);

// Imported by index.ts before React mounts so Android headless delivery can
// find the task. There is deliberately no startup call that resumes collection.
if (!TaskManager.isTaskDefined(locationTask)) {
  TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
    locationTask,
    async ({ data, error }) => {
      try {
        if (error || !gateway()) {
          await delivery.stop();
          return;
        }

        const latest = data?.locations?.at(-1);

        if (!latest) return;

        const point = {
          latitude: latest.coords.latitude,
          longitude: latest.coords.longitude,
          timestamp: latest.timestamp,
          ...(typeof latest.coords.accuracy === 'number'
            ? { accuracyMeters: latest.coords.accuracy }
            : {}),
        };

        if (callback) await callback(point);
        else {
          await delivery.deliver(point);
        }
      } catch {
        // Never log coordinates, access tokens or native/provider diagnostics.
        nativeActive = false;

        try {
          await stopNative();
        } catch {
          /* Stop remains available for retry. */
        }
      }
    },
  );
}

/** What sharing needs from the login. */
export interface LocationSessionSource {
  locationCredential(): Promise<Credential>;
  onSessionCleared(listener: () => void): () => void;
  onBeforeLogout?(listener: () => Promise<void>): () => void;
}

/** Wire the sharing controller to this phone's GPS, storage and the server. */
export function createNativeSharing(source: LocationSessionSource) {
  const options = gatewayOptions();
  const endpoint = gateway();
  const transport = endpoint ? createShareTransport(endpoint, fetch, options) : undefined;
  let background = false;
  let pendingCreate: { group: string; seconds: number; pinId?: string; key: string } | undefined;
  let current: StoredShare | undefined;
  let activeArrivalAlert = false;
  let foregroundAbort = new AbortController();
  const identity = Symbol();
  let startRequest = 0;
  let preparingForeground = false;

  const controller = new SharingController(
    {
      available: async () =>
        Platform.OS === 'android' &&
        !!endpoint &&
        await Location.hasServicesEnabledAsync() &&
        await TaskManager.isAvailableAsync(),
      permission,
      requestPermission: async useBackground => {
        const foreground = await Location.getForegroundPermissionsAsync();
        if (!foreground.granted && !(await Location.requestForegroundPermissionsAsync()).granted) {
          return false;
        }

        if (useBackground) {
          // The screen explains Android's settings transition before this call.
          const background = await Location.getBackgroundPermissionsAsync();
          if (!background.granted && !(await Location.requestBackgroundPermissionsAsync()).granted) {
            return false;
          }

          if (
            Number(Platform.Version) >= 33 &&
            !await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
          ) {
            if (
              await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) !==
              PermissionsAndroid.RESULTS.GRANTED
            ) {
              return false;
            }
          }
        }

        return permission(useBackground);
      },
      start: async (useBackground, onPoint) => {
        foregroundAbort = new AbortController();
        callback = onPoint;

        const options = {
          // Location counts an arrival only from a fix within 50 m; Balanced gives about 100 m.
          accuracy: current?.arrivalAlertEnabled
            ? Location.Accuracy.High
            : Location.Accuracy.Balanced,
          // Do not gate stationary fixes on movement: callback delivery also
          // drives local expiry cleanup for timed shares.
          distanceInterval: 0,
          // A position older than a few seconds is what made the map lag behind.
          timeInterval: useBackground ? 5_000 : 2_000,
        };

        if (useBackground) {
          await Location.startLocationUpdatesAsync(locationTask, {
            ...options,
            foregroundService: {
              notificationTitle: 'CircleUp location sharing',
              notificationBody: 'Sharing with your group. Open CircleUp to stop.',
              killServiceOnDestroy: true,
            },
          });
        } else {
          watcher = await Location.watchPositionAsync(
            options,
            point => {
              void onPoint({
                latitude: point.coords.latitude,
                longitude: point.coords.longitude,
                timestamp: point.timestamp,
                ...(typeof point.coords.accuracy === 'number'
                  ? { accuracyMeters: point.coords.accuracy }
                  : {}),
              }).catch(() => {});
            },
            () => {
              void controller.stop();
            },
          );
        }

        nativeActive = true;
      },
      stop: async () => {
        foregroundAbort.abort();
        await stopNative();
      },
    },
    {
      start: async (group, seconds, arrivalAlert) => {
        if (!transport || seconds > 300) throw new Error('Choose a sharing duration up to five minutes.');
        const credential = await source.locationCredential();

        if (credential.expiresAt < Date.now() + seconds * 1000) {
          throw new Error('Sign in again before starting this share.');
        }

        if (
          !pendingCreate ||
          pendingCreate.group !== group ||
          pendingCreate.seconds !== seconds ||
          pendingCreate.pinId !== arrivalAlert?.pinId
        ) {
          pendingCreate = {
            group,
            seconds,
            pinId: arrivalAlert?.pinId,
            key: `location-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          };
        }

        const share = await transport.create(
          group,
          seconds,
          credential,
          pendingCreate.key,
          arrivalAlert,
        );

        current = {
          group,
          gateway: endpoint!,
          startedAt: Date.now(),
          id: share.id,
          endsAt: Date.parse(share.endsAt),
          token: credential.token,
          tokenExpiresAt: credential.expiresAt,
          sequence: 0,
          background,
          arrivalAlertEnabled: !!arrivalAlert,
        };

        try {
          if (!validShare(current, Date.now(), options)) throw new Error('Invalid share lifetime');
          memory = current;

          if (background) {
            await storage(async () => {
              await SecureStore.setItemAsync(vaultKey, JSON.stringify(current), {
                keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
              });
            });

            delivery.activate();
          }
        } catch (error) {
          // The service may already have admitted a share when native storage
          // fails. Cancel that ID before returning a failed start to the screen.
          memory = current;

          try {
            await delivery.stop();
          } catch {
            /* The next Stop/start retries cancellation. */
          }

          throw error;
        }

        pendingCreate = undefined;

        return share;
      },
      point: async (_group, _id, point) => {
        if (background) {
          await delivery.deliver(point);
          return;
        }

        if (!current || !validShare(current, Date.now(), options)) throw new Error('Sharing expired');
        if (foregroundSending) return;
        foregroundSending = true;

        try {
          current.sequence++;
          await transport!.point(current, point, foregroundAbort.signal);
        } finally {
          foregroundSending = false;
        }
      },
      stop: async () => {
        if (background) await delivery.stop();
        else {
          const share = current;
          await clearVault();
          if (share) await transport!.stop(share);
        }

        current = undefined;
        activeArrivalAlert = false;
      },
    },
    !!endpoint && Platform.OS === 'android',
  );

  /** Stop everything this screen started, throwing if it needs a retry. */
  async function stopAll() {
    foregroundAbort.abort();
    delivery.invalidate();
    await controller.stop();

    try {
      await delivery.stop();
    } catch {
      throw new Error('Stop needs retry. Native collection has been stopped where possible.');
    }

    if (controller.state !== 'stopped') throw new Error('Stop needs retry.');
    if (owner === identity) owner = undefined;
  }

  let logoutCleanupActive = false;
  const beforeLogout = async () => {
    logoutCleanupActive = true;
    ++startRequest;
    preparingForeground = false;

    try {
      await stopAll();
    } catch {
      // Stop locally where possible; logout must not be blocked by a failed
      // server cancellation. The share remains bounded by its server expiry.
    } finally {
      logoutCleanupActive = false;
    }
  };
  const unsubscribeBeforeLogout = source.onBeforeLogout?.(beforeLogout);
  const unsubscribe = source.onSessionCleared(() => {
    if (logoutCleanupActive) return;
    ++startRequest;
    preparingForeground = false;
    void stopAll().catch(() => {});
  });

  return {
    enabled: !!endpoint && Platform.OS === 'android',
    state: () => controller.state === 'sharing' && !nativeActive ? 'stop-pending' : controller.state,

    /** Stop any earlier share, then start a new one. */
    async start(
      group: string,
      seconds: number,
      useBackground: boolean,
      arrivalAlert?: ArrivalAlertRequest,
    ) {
      if (owner && owner !== identity) throw new Error('Stop the previous group share first.');
      const request = ++startRequest;

      preparingForeground = !useBackground;
      await stopAll();
      if (request !== startRequest) return;
      preparingForeground = false;
      owner = identity;
      background = useBackground;

      try {
        await controller.start(group, seconds, useBackground, true, arrivalAlert);
        activeArrivalAlert =
          controller.state === 'sharing' && current?.arrivalAlertEnabled === true;
      } catch (error) {
        if (controller.state === 'stopped' && owner === identity) owner = undefined;
        throw error;
      }
    },

    /** Read current saved pins without returning or retaining their coordinates. */
    async savedPins(group: string): Promise<ShareChoices> {
      if (!transport) throw new Error('Verified Location integration is required.');
      return transport.savedPins(group, await source.locationCredential());
    },

    arrivalAlertActive: () => activeArrivalAlert,

    /** Read the position once and post it as a pin; no live share is started. */
    async sendSpot(group: string) {
      if (!transport || Platform.OS !== 'android') {
        throw new Error('Verified Location integration is required.');
      }

      const granted =
        (await Location.getForegroundPermissionsAsync()).granted ||
        (await Location.requestForegroundPermissionsAsync()).granted;
      if (!granted) throw new Error('Location permission is required.');

      const { coords, timestamp } = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      await transport.pin(
        group,
        { latitude: coords.latitude, longitude: coords.longitude, timestamp },
        await source.locationCredential(),
      );
    },

    /** Revoke the alert on the server while leaving location sharing active. */
    async revokeArrivalAlert() {
      if (!current || !activeArrivalAlert) throw new Error('No active arrival alert consent.');
      const share = current;

      await transport!.revokeArrivalAlert(share);
      share.arrivalAlertEnabled = false;
      activeArrivalAlert = false;
      memory = share;

      if (background) {
        try {
          await storage(async () => {
            const existing = await readVault();
            if (!existing || existing.id !== share.id) return;

            const updated = { ...existing, arrivalAlertEnabled: false };
            await SecureStore.setItemAsync(vaultKey, JSON.stringify(updated), {
              keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
            });
            memory = updated;
            current = updated;
          });
        } catch {
          throw new Error(
            'Arrival alert consent was revoked, but mobile state cleanup failed. Stop sharing to finish cleanup.',
          );
        }
      }
    },

    stop: () => {
      ++startRequest;
      preparingForeground = false;
      return stopAll();
    },

    check: () => controller.checkPermission(),

    backgrounded: () => {
      if (preparingForeground) {
        ++startRequest;
        preparingForeground = false;
      }

      return controller.backgrounded();
    },

    /** Unhook from the login and stop sharing when the runtime is torn down. */
    async dispose() {
      unsubscribeBeforeLogout?.();
      unsubscribe();
      ++startRequest;
      preparingForeground = false;
      await stopAll();
    },
  };
}
