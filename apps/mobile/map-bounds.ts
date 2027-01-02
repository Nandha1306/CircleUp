import { isGeographicMarker } from '../../packages/location-ui/geographic';
import type { Marker } from '../../packages/location-ui/model';

/** MapLibre expects west, south, east and north in that order. */
export function markerBounds(markers: Marker[]): [number, number, number, number] | undefined {
  const points = markers.filter(isGeographicMarker);
  if (!points.length) return undefined;
  return [
    Math.min(...points.map(point => point.longitude)),
    Math.min(...points.map(point => point.latitude)),
    Math.max(...points.map(point => point.longitude)),
    Math.max(...points.map(point => point.latitude)),
  ];
}
