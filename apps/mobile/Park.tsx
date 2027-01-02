import React, { useContext, useEffect } from 'react';
import { AppState, View, Text } from 'react-native';
import { park, type MapProps } from '../../packages/location-ui/model';
import { MapVisibility } from '../../packages/location-ui/MapVisibility';
import { GeographicMap } from './GeographicMap';

/** Keep simulated park coordinates separate from real geographic positions. */
export function Park(props: MapProps) {
  return props.mode === 'real' ? <GeographicMap {...props} /> : <DemoPark {...props} />;
}

// AppState is the native equivalent of the web visibility event.
function DemoPark({ foreground, markers }: MapProps) {
  const shown = useContext(MapVisibility);
  useEffect(() => {
    foreground(shown && AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', s => foreground(shown && s === 'active'));
    return () => sub.remove();
  }, [foreground, shown]);

  return (
    <View
      style={{
        overflow: 'hidden',
        aspectRatio: 5 / 3,
        borderRadius: 16,
        backgroundColor: '#fffaf0',
      }}
    >
      {park.map(([x, y, w, h, c], i) => (
        <View
          key={i}
          style={{
            position: 'absolute',
            left: `${x}%`,
            top: `${y}%`,
            width: `${w}%`,
            height: `${h}%`,
            backgroundColor: c,
          }}
        />
      ))}
      {['West gate', 'Garden', 'East bridge'].map((name, i) => (
        <Text
          key={name}
          style={{
            position: 'absolute',
            left: `${[15, 50, 80][i]}%`,
            top: `${[76, 8, 69][i]}%`,
            marginLeft: -36,
            width: 72,
            textAlign: 'center',
            fontSize: 12,
            color: '#10384b',
          }}
        >
          {name}
        </Text>
      ))}
      {markers.map(m => (
        <Text
          key={m.key}
          accessibilityLabel={m.label}
          style={{
            position: 'absolute',
            left: `${m.x}%`,
            top: `${m.y}%`,
            marginLeft: m.pin ? -26 : -13,
            marginTop: m.pin ? -26 : -13,
            backgroundColor: m.pin ? '#bc4909' : '#145bc0',
            color: 'white',
            borderWidth: 2,
            borderColor: 'white',
            borderRadius: 13,
            borderBottomRightRadius: m.pin ? 0 : 13,
            width: 26,
            height: 26,
            textAlign: 'center',
            lineHeight: 21,
            fontWeight: '700',
          }}
        >
          {m.pin ? 'P' : m.label.slice(-1)}
        </Text>
      ))}
    </View>
  );
}
