import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Pressable, Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, ViewAnnotation, type CameraRef } from '@maplibre/maplibre-react-native';
import { isGeographicMarker, mapStyle, markerFeatures } from '../../packages/location-ui/geographic';
import { MapVisibility } from '../../packages/location-ui/MapVisibility';
import type { MapProps } from '../../packages/location-ui/model';
import { markerBounds } from './map-bounds';

/** Draw authorized positions locally over the same street style used on the web. */
export function GeographicMap({ foreground, markers, compact }: MapProps) {
  const shown = useContext(MapVisibility);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState('');
  const [attempt, retry] = useState(0);
  const camera = useRef<CameraRef>(null);
  const fitted = useRef(false);
  const visible = shown && active;
  const features = useMemo(() => markerFeatures(visible ? markers : []), [markers, visible]);
  const points = useMemo(() => visible ? markers.filter(isGeographicMarker) : [], [markers, visible]);

  useEffect(() => {
    const change = (state: string) => setActive(state === 'active');
    change(AppState.currentState ?? 'inactive');
    const subscription = AppState.addEventListener('change', change);
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    foreground(visible);
    if (!visible) {
      setReady(false);
      setError('');
      fitted.current = false;
    }
  }, [foreground, visible]);

  useEffect(() => {
    if (!visible || ready || error) return;
    const timer = setTimeout(() => setError('Map tiles are taking too long. Check your connection.'), 15000);
    return () => clearTimeout(timer);
  }, [visible, ready, error, attempt]);

  /** Move the camera using only the positions currently authorized for this screen. */
  function fit() {
    const bounds = markerBounds(points);
    if (!bounds || !camera.current) return;
    if (bounds[0] === bounds[2] && bounds[1] === bounds[3]) {
      camera.current.jumpTo({ center: [bounds[0], bounds[1]], zoom: 15 });
    } else {
      camera.current.fitBounds(bounds, {
        padding: { top: 48, right: 48, bottom: 48, left: 48 }, duration: 0,
      });
    }
  }

  /** Start a fresh map and fit its camera when it finishes loading. */
  function retryMap() {
    fitted.current = false;
    setReady(false);
    setError('');
    retry(n => n + 1);
  }

  /** Attribution links can fail independently of the map. */
  function openAttribution(url: string) {
    setLinkError('');
    void Linking.openURL(url).catch(() => setLinkError('Could not open the attribution link.'));
  }

  useEffect(() => {
    if (!ready || !visible) return;
    if (!points.length && fitted.current) {
      camera.current?.jumpTo({ center: [0, 20], zoom: 1 });
      fitted.current = false;
    } else if (points.length && !fitted.current) {
      fit();
      fitted.current = true;
    }
  }, [ready, visible, points]);

  if (!visible) return null;

  return <View style={{ gap: 8 }}>
    <View style={{ height: compact ? 180 : 320, borderRadius: 16, overflow: 'hidden', backgroundColor: '#fffaf0' }}>
      <Map
        key={attempt}
        style={{ flex: 1 }}
        mapStyle={mapStyle}
        attribution
        dragPan={!compact}
        touchZoom={!compact}
        touchRotate={!compact}
        touchPitch={!compact}
        onDidFinishLoadingMap={() => { setReady(true); setError(''); }}
        onDidFailLoadingMap={() => { setReady(false); setError('The map could not load. Check your connection.'); }}
      >
        <Camera ref={camera} initialViewState={{ center: [0, 20], zoom: 1 }} maxZoom={16} />
        <GeoJSONSource id="group-positions" data={features}>
          <Layer id="members" type="circle" filter={['==', ['get', 'pin'], false]} paint={{
            'circle-color': '#145bc0', 'circle-radius': 9, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2,
          }} />
          <Layer id="pins" type="circle" filter={['==', ['get', 'pin'], true]} paint={{
            'circle-color': '#bc4909', 'circle-radius': 11, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2,
          }} />
        </GeoJSONSource>
        {/* Native text keeps member names out of remote glyph requests. */}
        {points.map(point => <ViewAnnotation
          key={point.key}
          id={point.key}
          lngLat={[point.longitude, point.latitude]}
          anchor="bottom"
          offset={[0, -12]}
        >
          <Text style={{ color: '#10384b', backgroundColor: '#ffffff', paddingHorizontal: 4, borderRadius: 4 }}>
            {point.label}
          </Text>
        </ViewAnnotation>)}
      </Map>
    </View>
    {!ready && !error && <Text accessibilityLiveRegion="polite">Loading map…</Text>}
    {!!error && <View>
      <Text accessibilityRole="alert">{error}</Text>
      <Pressable accessibilityRole="button" onPress={retryMap} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: '#145bc0' }}>Retry map</Text>
      </Pressable>
    </View>}
    {!compact && <Pressable accessibilityRole="button" disabled={!ready || !points.length} onPress={fit} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: ready && points.length ? '#145bc0' : '#64748b' }}>Fit group on map</Text>
    </Pressable>}
    <Text>
      <Text onPress={() => openAttribution('https://openfreemap.org/')}>OpenFreeMap</Text>
      {' · '}
      <Text onPress={() => openAttribution('https://openmaptiles.org/')}>© OpenMapTiles</Text>
      {' · '}
      <Text onPress={() => openAttribution('https://www.openstreetmap.org/copyright')}>© OpenStreetMap contributors</Text>
    </Text>
    {!!linkError && <Text accessibilityRole="alert">{linkError}</Text>}
  </View>;
}
