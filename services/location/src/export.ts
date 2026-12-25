import type { Pool } from 'pg';

/** Coordinates and timestamp from a live location point. */
export interface ExportedPointPosition {
  latitude: number;
  longitude: number;
  capturedAt: string;
  accuracyMeters?: number;
}

/** Coordinates and optional label from a saved pin. */
export interface ExportedPinPosition {
  latitude: number;
  longitude: number;
  label?: string;
}

/** Everything Location stores about one signed-in member for download. */
export interface LocationExport {
  shares: { id: string; circleId: string; endsAt: string; stopped: boolean }[];
  currentPoints: { shareId: string; position: ExportedPointPosition; expiresAt: string }[];
  pins: { id: string; circleId: string; position: ExportedPinPosition; expiresAt: string }[];
  arrivalAlerts: {
    shareId: string;
    circleId: string;
    pinId: string;
    destination: ExportedPinPosition;
    destinationLabel: string;
    consentedAt: string;
    reachedAt?: string;
    revokedAt?: string;
  }[];
}

/** Pick only coordinate, time and accuracy fields from a stored point jsonb object. */
function pickPoint(value: unknown): ExportedPointPosition {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const position: ExportedPointPosition = {
    latitude: Number(raw.latitude),
    longitude: Number(raw.longitude),
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : '',
  };

  if (typeof raw.accuracyMeters === 'number' && Number.isFinite(raw.accuracyMeters)) {
    position.accuracyMeters = raw.accuracyMeters;
  }

  return position;
}

/** Pick only coordinate and label fields from a stored pin jsonb object. */
function pickPin(value: unknown): ExportedPinPosition {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const position: ExportedPinPosition = {
    latitude: Number(raw.latitude),
    longitude: Number(raw.longitude),
  };

  if (typeof raw.label === 'string') {
    position.label = raw.label;
  }

  return position;
}

/** Read one member's own shares, unexpired points on live shares and unexpired pins. */
export async function memberExport(db: Pool, userId: string): Promise<LocationExport> {
  const sharesResult = await db.query<{
    id: string;
    circleId: string;
    endsAt: Date;
    stopped: boolean;
  }>(
    `SELECT
      id,
      gid AS "circleId",
      ends AS "endsAt",
      stopped
    FROM location_shares
    WHERE uid = $1
    ORDER BY ends DESC, id DESC`,
    [userId],
  );

  const pointsResult = await db.query<{
    shareId: string;
    point: unknown;
    expiresAt: Date;
  }>(
    `SELECT
      p.share AS "shareId",
      p.point,
      p.expires AS "expiresAt"
    FROM location_points p
    JOIN location_shares s ON s.id = p.share
    WHERE s.uid = $1
      AND NOT s.stopped
      AND s.ends > clock_timestamp()
      AND p.expires > clock_timestamp()
    ORDER BY p.expires DESC, p.share DESC`,
    [userId],
  );

  const pinsResult = await db.query<{
    id: string;
    circleId: string;
    position: unknown;
    expiresAt: Date;
  }>(
    `SELECT
      id,
      gid AS "circleId",
      position,
      expires AS "expiresAt"
    FROM location_pins
    WHERE uid = $1
      AND expires > clock_timestamp()
    ORDER BY expires DESC, id DESC`,
    [userId],
  );

  const alertsResult = await db.query<{
    shareId: string;
    circleId: string;
    pinId: string;
    destination: unknown;
    destinationLabel: string;
    consentedAt: Date;
    reachedAt: Date | null;
    revokedAt: Date | null;
  }>(
    `SELECT
      share_id AS "shareId",
      group_id AS "circleId",
      pin_id AS "pinId",
      destination,
      destination_label AS "destinationLabel",
      consented_at AS "consentedAt",
      reached_at AS "reachedAt",
      revoked_at AS "revokedAt"
    FROM location_arrival_alerts
    WHERE owner_id=$1
    ORDER BY consented_at DESC,share_id DESC`,
    [userId],
  );

  return {
    shares: sharesResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      endsAt: row.endsAt.toISOString(),
      stopped: row.stopped,
    })),
    currentPoints: pointsResult.rows.map(row => ({
      shareId: row.shareId,
      position: pickPoint(row.point),
      expiresAt: row.expiresAt.toISOString(),
    })),
    pins: pinsResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      position: pickPin(row.position),
      expiresAt: row.expiresAt.toISOString(),
    })),
    arrivalAlerts: alertsResult.rows.map(row => ({
      shareId: row.shareId,
      circleId: row.circleId,
      pinId: row.pinId,
      destination: pickPin(row.destination),
      destinationLabel: row.destinationLabel,
      consentedAt: row.consentedAt.toISOString(),
      ...(row.reachedAt ? { reachedAt: row.reachedAt.toISOString() } : {}),
      ...(row.revokedAt ? { revokedAt: row.revokedAt.toISOString() } : {}),
    })),
  };
}
