import { useEffect, useState } from 'react';
import { GeographicMap } from '../GeographicMap';
import { geographicMarkersFor } from '../../../packages/location-ui/geographic';
import type { Snapshot } from '../../../packages/location-ui/model';

/** Read-only authorized snapshot: this never requests permission or starts sharing. */
export function TodayMapPreview({ snapshot, names, open }: {
  snapshot: Snapshot;
  names: Record<string, string>;
  open(): void;
}) {
  const [now, setNow] = useState(Date.now());
  const [visible, setVisible] = useState(typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const markers = visible ? geographicMarkersFor(snapshot, Math.max(now, Date.now()), names) : [];
  return <section className="today-map" aria-label="Location preview">
    <h3>Map</h3>
    <GeographicMap mode="real" foreground={setVisible} markers={markers} />
    <p>{markers.filter(marker => !marker.pin).length} current shared positions</p>
    <p>Map tiles come from OpenFreeMap. The provider sees the area viewed, without circle credentials or member markers.</p>
    <button type="button" onClick={open}>Open full map</button>
  </section>;
}
