import type { GeographicMarker } from '../../../../packages/location-ui/geographic';

/** Build a preview only when both coordinate fields contain valid values. */
export function placePreviewMarker(latitude: string, longitude: string, name: string): GeographicMarker | undefined {
  if (!latitude.trim() || !longitude.trim()) return undefined;
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) return undefined;
  return { key: 'place-preview', label: name.trim() || 'Place', pin: true, latitude: lat, longitude: lng, x: 0, y: 0 };
}
