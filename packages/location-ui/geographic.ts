import type { Marker, Position, Snapshot } from './model';

/** The street-map style, and a marker that has real coordinates. */
export const mapStyle = 'https://tiles.openfreemap.org/styles/liberty';
export type GeographicMarker = Marker & { latitude: number; longitude: number };

/** Reject positions outside the real latitude and longitude range. */
export function validPosition(position: Position): boolean {
  return Number.isFinite(position.latitude) &&
    Math.abs(position.latitude) <= 90 &&
    Number.isFinite(position.longitude) &&
    Math.abs(position.longitude) <= 180;
}

/** A maps search for one position; it opens on Android and iPhone without a key. */
export function mapsLink(position: Position): string | undefined {
  if (!validPosition(position)) return undefined;

  return `https://www.google.com/maps/search/?api=1&query=${position.latitude},${position.longitude}`;
}

/** Real coordinates stay in degrees; park percentages are never used for positioning. */
export function geographicMarkersFor(
  data: Snapshot,
  now: number,
  labels: Record<string, string> = {},
): GeographicMarker[] {
  const markers: GeographicMarker[] = [];

  /** Keep only markers with valid coordinates. */
  function add(position: Position, key: string, label: string, pin: boolean) {
    if (!validPosition(position)) return;
    markers.push({ ...position, key, label, pin, x: 0, y: 0 });
  }

  for (const share of data.shares) {
    if (
      Date.parse(share.endsAt) > now &&
      share.latestPoint &&
      Date.parse(share.latestPointExpiresAt ?? '') > now
    ) {
      add(share.latestPoint, share.id, labels[share.userId] || 'Member', false);
    }
  }

  for (const pin of data.pins) {
    if (Date.parse(pin.expiresAt) > now) {
      add(pin.position, pin.id, pin.position.label || 'Pin', true);
    }
  }

  return markers;
}

/** Tell street-map markers from old park markers, which have no coordinates. */
export function isGeographicMarker(marker: Marker): marker is GeographicMarker {
  return marker.latitude !== undefined &&
    marker.longitude !== undefined &&
    validPosition({ latitude: marker.latitude, longitude: marker.longitude });
}

/** Convert markers to GeoJSON. */
export function markerFeatures(markers: Marker[]) {
  return {
    type: 'FeatureCollection' as const,
    features: markers.filter(isGeographicMarker).map(marker => ({
      type: 'Feature' as const,
      id: marker.key,
      geometry: { type: 'Point' as const, coordinates: [marker.longitude, marker.latitude] },
      properties: { label: marker.label, pin: marker.pin },
    })),
  };
}
