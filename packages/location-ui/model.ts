// Legacy park coordinates remain isolated from the signed-in geographic map.
export type Position = { latitude: number; longitude: number; label?: string };
export type Share = {
  id: string;
  userId: string;
  endsAt: string;
  arrivalAlert?: { pinId: string; label: string };
  latestPoint?: Position;
  latestPointExpiresAt?: string;
};
export type Snapshot = {
  /** A school class: only the teacher sees what students share. */
  school?: boolean;
  shares: Share[];
  pins: { id: string; userId: string; expiresAt: string; position: Position }[];
};
export type Marker = {
  key: string;
  label: string;
  x: number;
  y: number;
  pin: boolean;
  latitude?: number;
  longitude?: number;
};
export type MapProps = {
  markers: Marker[];
  foreground: (visible: boolean) => void;
  mode?: 'demo' | 'real';
  compact?: boolean;
};
export const places = [
  { label: 'West gate', latitude: 0.002, longitude: 0.0015 },
  { label: 'Garden', latitude: 0.0042, longitude: 0.005 },
  { label: 'East bridge', latitude: 0.0025, longitude: 0.008 },
];

// Fixed demo park bounds keep a stationary pin in place as people move.
/** Turn live shares and pins into map markers, naming people when a lookup is given. */
export function markersFor(data: Snapshot, now: number, nameFor?: (userId: string) => string) {
  const markers: Marker[] = [];

  /** Convert a position to its place on the demo park drawing. */
  function add(p: Position, key: string, label: string, pin: boolean) {
    const x = p.longitude * 10000,
      y = 100 - (p.latitude * 100) / 0.006;

    markers.push({ key, label, pin, x, y });
  }

  for (const s of data.shares)
    if (
      Date.parse(s.endsAt) > now &&
      s.latestPoint &&
      (!s.latestPointExpiresAt || Date.parse(s.latestPointExpiresAt) > now)
    )
      add(s.latestPoint, s.id, nameFor ? nameFor(s.userId) : 'User ' + s.userId[0], false);
  for (const p of data.pins)
    if (Date.parse(p.expiresAt) > now) add(p.position, p.id, p.position.label || 'Pin', true);
  return markers;
}

export const inside = (m: Marker) => m.x >= 0 && m.x <= 100 && m.y >= 0 && m.y <= 100;
// Rectangles describe paths, lawns and a canal in the same coordinate frame on both clients.
export const park = [
  [0, 0, 41, 39, '#d9e7ee'],
  [0, 46, 41, 54, '#e8e2d4'],
  [47, 0, 53, 39, '#b9dfbe'],
  [47, 46, 53, 54, '#d6e8ca'],
  [73, 0, 12, 100, '#8dcde8'],
  [0, 60, 100, 6, '#fffaf0'],
  [12, 0, 5, 100, '#fffaf0'],
  [0, 20, 57, 5, '#fffaf0'],
  [28, 66, 5, 34, '#fffaf0'],
  [57, 0, 4, 60, '#fffaf0'],
  [67, 59, 23, 8, '#f8edcb'],
  [19, 27, 15, 10, '#bacfd6'],
  [3, 71, 8, 21, '#d5c7b3'],
  [49, 73, 16, 18, '#afd3a8'],
] as const;
