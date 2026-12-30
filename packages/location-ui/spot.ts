import type { LocationBridge, Position } from './sharing';

/** Read the device position one time, then switch collection off again. */
export async function readSpot(bridge: LocationBridge, timeoutMs = 15_000): Promise<Position> {
  if (!await bridge.available() || !await bridge.requestPermission(false)) {
    throw new Error('Location permission is required.');
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    let found: (point: Position) => void;
    const first = new Promise<Position>((resolve, reject) => {
      found = resolve;
      timer = setTimeout(() => reject(new Error('Could not read your location.')), timeoutMs);
    });

    await bridge.start(false, async point => found(point));
    return await first;
  } finally {
    clearTimeout(timer);
    await bridge.stop();
  }
}
