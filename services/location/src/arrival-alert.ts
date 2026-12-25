import type { Pool, PoolClient } from 'pg';
import { locationArrivalEvent } from '../../../packages/events/contract.js';
import type { LocationArrivalEvent } from '../../../packages/events/contract.js';

export { locationArrivalEvent };
export type { LocationArrivalEvent } from '../../../packages/events/contract.js';

export type ArrivalPosition = {
  latitude: number;
  longitude: number;
};

export type ArrivalPoint = ArrivalPosition & {
  capturedAt: string;
  accuracyMeters?: number;
};

const earthRadiusMeters = 6_371_008.8;

/** Calculate great-circle distance between two latitude/longitude positions. */
export function haversineDistanceMeters(from: ArrivalPosition, to: ArrivalPosition): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(to.latitude - from.latitude);
  const longitudeDelta = radians(to.longitude - from.longitude);
  const fromLatitude = radians(from.latitude);
  const toLatitude = radians(to.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;

  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

/** Use only a present, accurate, non-future GPS fix no more than one minute old. */
export function isQualifyingArrival(
  point: ArrivalPoint,
  destination: ArrivalPosition,
  now: number,
): boolean {
  const capturedAt = Date.parse(point.capturedAt);
  const accuracy = point.accuracyMeters;

  return (
    Number.isFinite(capturedAt) &&
    capturedAt <= now &&
    now - capturedAt <= 60_000 &&
    typeof accuracy === 'number' &&
    Number.isFinite(accuracy) &&
    accuracy >= 0 &&
    accuracy <= 50 &&
    haversineDistanceMeters(point, destination) + accuracy <= 100
  );
}

/** Recheck consent, share lifetime and effective Location policy before inbox insertion. */
export async function arrivalEventIsCurrent(
  db: Pool | PoolClient,
  event: LocationArrivalEvent,
): Promise<boolean> {
  const result = await db.query(
    `SELECT 1
     FROM location_arrival_alerts a
     JOIN location_shares s ON s.id=a.share_id
     WHERE a.event_id=$1 AND a.share_id=$2 AND a.group_id=$3 AND a.owner_id=$4
       AND a.reached_at IS NOT NULL AND a.revoked_at IS NULL
       AND NOT s.stopped AND s.ends>clock_timestamp()
       AND COALESCE((
         SELECT (settings->>'enabled')::boolean
         FROM location_policy
         WHERE scope IN (
           'global',
           'region:'||s.region,
           'organization:'||lower(COALESCE(s.org,''))
         )
         ORDER BY CASE WHEN scope='global' THEN 0
                       WHEN scope LIKE 'region:%' THEN 1 ELSE 2 END DESC
         LIMIT 1
       ),false)`,
    [event.id, event.data.shareId, event.data.groupId, event.data.arrivedUserId],
  );

  return Boolean(result.rowCount);
}
