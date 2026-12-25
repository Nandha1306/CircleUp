import React, { useEffect, useRef, useState } from 'react';
import type { MapProps } from '../../packages/location-ui/model';
import { isGeographicMarker, mapStyle } from '../../packages/location-ui/geographic';
import { MapReadiness } from './map-readiness';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';

/** Draw member positions and pins on the free OpenFreeMap street map. */
export function GeographicMap({ foreground, markers }: MapProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<import('maplibre-gl').Map | undefined>(undefined);
  const current = useRef(markers);

  current.current = markers;

  // The parent rebuilds this list twice a second; redraw only when a shown marker really changed.
  const drawn = JSON.stringify(markers.filter(isGeographicMarker));
  const [ready, setReady] = useState(false);
  const [tilesReady, setTilesReady] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);

  // Tell the location code to stop while the tab is hidden.
  useEffect(() => {
    /** Tell the location code whether the tab is visible. */
    const change = () => foreground(!document.hidden);
    change();
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [foreground]);

  // Create the map once, and again when the member presses Retry.
  useEffect(() => {
    let disposed = false;
    let instance: import('maplibre-gl').Map | undefined;
    const readiness = new MapReadiness();

    const timeout = setTimeout(() => {
      if (!disposed && !readiness.current().tilesReady) {
        setError('Map tiles are taking too long. Check your connection or retry.');
      }
    }, 15000);

    setReady(false);
    setTilesReady(false);
    setError('');

    void import('maplibre-gl')
      .then(library => {
        if (disposed || !container.current) return;
        library.setWorkerUrl(workerUrl);

        instance = new library.Map({
          container: container.current,
          style: mapStyle,
          center: [0, 20],
          zoom: 1,
          attributionControl: { compact: false },
        });

        map.current = instance;
        instance.addControl(new library.NavigationControl({ showCompass: false }));

        /** Record whether the map and its tiles have finished drawing. */
        const updateReadiness = () => {
          if (disposed) return;
          const state = readiness.render(instance!);

          setReady(previous => previous === state.rendererReady ? previous : state.rendererReady);
          setTilesReady(previous => previous === state.tilesReady ? previous : state.tilesReady);

          if (state.tilesReady) {
            clearTimeout(timeout);
            setError('');
          }
        };

        instance.on('style.load', () => readiness.styleLoad());

        instance.on('styledataloading', () => {
          readiness.styleLoading();
          setReady(false);
          setTilesReady(false);
        });

        instance.on('movestart', () => {
          readiness.moveStart();
          setTilesReady(false);
        });

        instance.on('render', updateReadiness);
        instance.on('idle', updateReadiness);
        instance.on('load', updateReadiness);

        instance.on('error', () => {
          if (!disposed) {
            readiness.error();
            setTilesReady(false);
            setError('Some map tiles are unavailable. Member positions are listed below.');
          }
        });
      })
      .catch(() => {
        if (!disposed) {
          setError('This browser could not open the map. WebGL2 and an internet connection are required.');
        }
      });

    return () => {
      disposed = true;
      clearTimeout(timeout);
      map.current = undefined;
      instance?.remove();
    };
  }, [attempt]);

  // Replace the drawn markers when they change.
  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    let disposed = false;
    const rendered: import('maplibre-gl').Marker[] = [];

    void import('maplibre-gl').then(({ Marker }) => {
      if (disposed) return;

      for (const marker of current.current.filter(isGeographicMarker)) {
        const element = document.createElement('span');
        element.textContent = marker.pin ? 'P' : '●';
        element.title = marker.label;
        element.setAttribute('aria-label', marker.label);
        element.dataset.groupMarker = marker.key;

        Object.assign(element.style, {
          background: marker.pin ? '#bc4909' : '#145bc0',
          color: 'white',
          border: '2px solid white',
          borderRadius: '50%',
          padding: '5px 8px',
        });

        rendered.push(
          new Marker({ element }).setLngLat([marker.longitude, marker.latitude]).addTo(instance),
        );
      }
    });

    return () => {
      disposed = true;
      rendered.forEach(marker => marker.remove());
    };
  }, [drawn, ready, attempt]);

  /** Move the map so every shown marker is visible. */
  function fit() {
    const points = current.current.filter(isGeographicMarker);
    if (!map.current || !points.length) return;
    const longitudes = points.map(point => point.longitude);
    const latitudes = points.map(point => point.latitude);

    map.current.fitBounds(
      [
        [Math.min(...longitudes), Math.min(...latitudes)],
        [Math.max(...longitudes), Math.max(...latitudes)],
      ],
      { padding: 48, maxZoom: 15, duration: 0 },
    );
  }

  return <section aria-label="Group geographic map" aria-busy={!ready} data-map-tiles-ready={tilesReady}>
    <div
      ref={container}
      aria-label="Interactive group map"
      style={{ height: 320, borderRadius: 16, overflow: 'hidden' }}
    />
    {!ready && !error && <p role="status">Loading map…</p>}
    {ready && !tilesReady && !error && <p role="status">
      Map is rendered; loading tiles and labels for this area...
    </p>}
    {error && <p role="alert">
      {error} <button onClick={() => retry(value => value + 1)}>Retry map</button>
    </p>}
    <button disabled={!ready || !markers.length} onClick={fit}>
      Fit group on map
    </button>
    <small style={{ display: 'block', padding: '8px 0' }}>
      <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">
        OpenFreeMap
      </a>
      {' · '}
      <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">
        © OpenMapTiles
      </a>
      {' · '}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
        © OpenStreetMap contributors
      </a>
    </small>
  </section>;
}
