import React, { useCallback, useContext, useEffect, useState, type ComponentType } from 'react';
import { memberName, type NamedMember } from '../member-ui/names';
import type { MemberSessionAccess } from '../member-ui/session';
import { LocationClient } from './client';
import { geographicMarkersFor, mapsLink } from './geographic';
import type { MapProps, Snapshot } from './model';
import { MapVisibility } from './MapVisibility';

type Props = {
  id: string;
  session: MemberSessionAccess;
  members?: NamedMember[];
  locationOrigin?: string;
  liveMode?: boolean;
  liveSnapshot?: Snapshot;
  openUrl?: (url: string) => void;
  MapView?: ComponentType<MapProps>;
  Line: ComponentType<{ text: string }>;
  Button: ComponentType<{ label: string; press(): void; disabled: boolean }>;
};

/**
 * List who is sharing and which pins exist, for a signed-in app without a device location bridge.
 * It only reads. The parent keys it by circle, so one circle's positions never reach another.
 */
export function SharedPlaces({
  id,
  session,
  members = [],
  locationOrigin = 'http://127.0.0.1:8105',
  liveMode,
  liveSnapshot,
  openUrl,
  MapView,
  Line,
  Button,
}: Props) {
  const [polled, setPolled] = useState<Snapshot>();
  const [failure, setFailure] = useState('');
  const [clock, tick] = useState(Date.now());
  // The accessible list remains available before a renderer reports its lifecycle.
  const [foreground, setForeground] = useState(true);
  const shown = useContext(MapVisibility);
  const onForeground = useCallback((active: boolean) => {
    setForeground(active);
    if (!active) setPolled(undefined);
  }, []);

  // Without a live feed, ask every two seconds.
  useEffect(() => {
    if (liveMode || !foreground || !shown) return;
    let client: LocationClient;

    try {
      client = new LocationClient(id, locationOrigin, session);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Location unavailable.');
      return;
    }

    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;

    /** Load the latest positions, and clear the list if access or the connection is lost. */
    async function read() {
      try {
        const next = await client.read();
        if (disposed) return;
        setPolled(next);
        setFailure('');
      } catch (error) {
        if (disposed) return;
        setPolled(undefined);
        setFailure(error instanceof Error ? error.message : 'Location unavailable.');
      }

      if (!disposed) timer = setTimeout(() => void read(), 2000);
    }

    void read();

    return () => {
      disposed = true;
      clearTimeout(timer);
      client.close();
    };
  }, [id, locationOrigin, session, liveMode, foreground, shown]);

  // Expired positions disappear even while the network is silent.
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // The live snapshot is never copied, so positions leave the screen as soon as access ends.
  const data = foreground && shown ? (liveMode ? liveSnapshot : polled) : undefined;

  const labels = Object.fromEntries(
    members.map(member => [member.userId, memberName(members, member.userId)]),
  );

  const places = data ? geographicMarkersFor(data, Math.max(clock, Date.now()), labels) : [];

  return <>
    <Line text="Shared places" />
    {MapView && <>
      <Line text="Map tiles come from OpenFreeMap. The provider can see the area you view, but receives no group credentials or member markers." />
      <MapView mode="real" foreground={onForeground} markers={places} />
    </>}
    {!data && <Line text={failure || 'Loading shared places…'} />}
    {data && !places.length && <Line text="Nobody is sharing a location right now." />}
    {openUrl && places.length > 0 && <Line text="Opening Maps sends that position to your maps app." />}
    {places.map(place => {
      const link = mapsLink(place);

      return <React.Fragment key={place.key}>
        <Line text={(place.pin ? 'Pin · ' : '') + place.label} />
        {openUrl && link && <Button
          label={'Open ' + place.label + ' in Maps'}
          press={() => openUrl(link)}
          disabled={false}
        />}
      </React.Fragment>;
    })}
  </>;
}
