import { useEffect, useRef, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';

/** A place that admins recommend for events. */
export interface PlaceSuggestion {
  id: string;
  name: string;
  address: string;
  distanceMeters?: number;
}

/** Reads the device position once; rejects when the person says no. */
export type Locate = () => Promise<{ latitude: number; longitude: number }>;

/** The text an event keeps for a chosen place. */
export const placeText = (place: PlaceSuggestion) => `${place.name}, ${place.address}`.slice(0, 200);

/** One line for a suggestion, with the distance when it is known. */
export function placeLabel({ name, address, distanceMeters }: PlaceSuggestion): string {
  if (distanceMeters === undefined) return `${name} · ${address}`;
  const distance = distanceMeters < 950
    ? `${Math.round(distanceMeters / 10) * 10} m`
    : `${(distanceMeters / 1000).toFixed(1)} km`;

  return `${name} · ${address} · ${distance}`;
}

/** Load recommended places on request, by name or closest first. */
export function usePlaces({ origin, session, locate }: {
  origin: string;
  session: MemberSessionAccess;
  locate: Locate;
}) {
  const [places, setPlaces] = useState<PlaceSuggestion[]>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);

  // Leaving the form drops an answer that is still on its way.
  useEffect(() => () => request.current?.abort(), []);

  /** Ask for places; "near" reads the position first, only after the person pressed the button. */
  async function load(near: boolean) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');

    try {
      let position: object = {};

      if (near) {
        const found = await locate().catch(() => undefined);
        if (controller.signal.aborted) return;

        if (found) {
          // About 100 metres is close enough to sort places, so no exact position is sent.
          position = {
            latitude: Number(found.latitude.toFixed(3)),
            longitude: Number(found.longitude.toFixed(3)),
          };
        } else setMessage('Your position is not available, so places are sorted by name.');
      }

      const response = await fetch(origin + '/v1/places/suggestions', {
        method: 'POST',
        signal: controller.signal,
        credentials: 'omit',
        headers: {
          Authorization: 'Bearer ' + (await session.access(controller.signal)),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(position),
      });
      if (!response.ok) throw new Error('Places unavailable');

      const { items } = (await response.json()) as { items: PlaceSuggestion[] };
      if (controller.signal.aborted) return;

      setPlaces(items);
      if (!items.length) setMessage('No recommended places yet. Type any place you like.');
    } catch {
      if (!controller.signal.aborted) setMessage('Could not load places. You can still type one.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return { places, message, busy, load };
}
