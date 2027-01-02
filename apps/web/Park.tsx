import React, { useEffect } from 'react';
import { park, type MapProps } from '../../packages/location-ui/model';
import { GeographicMap } from './GeographicMap';
import { LocationLayout, LocationConsent } from './LocationLayout';

/** Choose the street map for real sharing and the simulated park for demos. */
export function Park(props: MapProps) {
  return props.mode === 'real' ? <GeographicMap {...props} /> : <DemoPark {...props} />;
}
Park.LocationLayout = LocationLayout;
Park.LocationConsent = LocationConsent;

// Clear the current view while this tab is hidden. Resume from a fresh snapshot.
/** A drawn park with markers, for demos without a real map. */
function DemoPark({ foreground, markers }: MapProps) {
  useEffect(() => {
    /** Tell the location code whether the tab is visible. */
    const change = () => foreground(!document.hidden);
    change();
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [foreground]);

  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        aspectRatio: '5/3',
        borderRadius: 16,
        background: '#fffaf0',
      }}
      role="img"
      aria-label="Demo park map. Markers listed below."
    >
      {park.map(([x, y, w, h, c], i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: x + '%',
            top: y + '%',
            width: w + '%',
            height: h + '%',
            background: c,
          }}
        />
      ))}
      {['West gate', 'Garden', 'East bridge'].map((name, i) => (
        <small
          key={name}
          style={{
            position: 'absolute',
            left: [15, 50, 80][i] + '%',
            top: [76, 8, 69][i] + '%',
            transform: 'translateX(-50%)',
            whiteSpace: 'nowrap',
          }}
        >
          {name}
        </small>
      ))}
      {markers.map((m) => (
        <span
          key={m.key}
          title={m.label}
          style={{
            position: 'absolute',
            left: m.x + '%',
            top: m.y + '%',
            transform: m.pin ? 'translate(-100%,-100%)' : 'translate(-50%,-50%)',
            background: m.pin ? '#bc4909' : '#145bc0',
            color: 'white',
            border: '2px solid white',
            borderRadius: m.pin ? '50% 50% 0' : '50%',
            width: 26,
            height: 26,
            textAlign: 'center',
            lineHeight: '26px',
            fontWeight: 700,
          }}
        >
          {m.pin ? 'P' : m.label.slice(-1)}
        </span>
      ))}
    </div>
  );
}
