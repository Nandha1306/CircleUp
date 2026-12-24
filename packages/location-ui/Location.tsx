import React, {
  useCallback,
  useEffect,
  useState,
  useRef,
  type ComponentType,
} from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { LiveLocation, type LocationBridgeFactory } from './LiveLocation';
import {
  inside,
  markersFor,
  places,
  type Snapshot,
  type Share,
  type MapProps,
} from './model';
import { memberName, type NamedMember } from '../member-ui/names';
type Props = {
  members?: NamedMember[];
  account: number;
  id: string;
  MapView: ComponentType<MapProps>;
  Line: ComponentType<{ text: string }>;
  Button: ComponentType<{
    label: string;
    press: () => void;
    disabled: boolean;
  }>;
  session?: MemberSessionAccess;
  locationOrigin?: string;
  liveMode?: boolean;
  liveSnapshot?: Snapshot;
  locationBridge?: LocationBridgeFactory;
};
const empty: Snapshot = { shares: [], pins: [] };

/**
 * Use the real map only where the app supplies device location; mobile and demo screens keep the park.
 * The parent keys this component by group and account so consent cannot cross sessions.
 */
export function Location(props: Props) {
  if (props.session && props.locationBridge) {
    return <LiveLocation {...props} session={props.session} />;
  }

  return <DemoLocation {...props} />;
}

/** Show the simulated park, where every position is a chosen fixture. */
function DemoLocation({ members, account, id, MapView, Line, Button, session, locationOrigin, liveMode, liveSnapshot }: Props) {
  const [data, setData] = useState(empty),
    [visible, foreground] = useState(true),
    [status, setStatus] = useState('Connecting…'),
    [busy, setBusy] = useState(false),
    [consent, confirm] = useState(false),
    [message, say] = useState(''),
    [place, choose] = useState(0),
    [revision, refresh] = useState(0);
  const epoch = useRef(0),
    own = useRef<string | undefined>(undefined);
  const [clock, tick] = useState(Date.now());
  const origin = (locationOrigin ?? 'http://127.0.0.1:8105') + '/v1/groups/' + id + '/location';
  // A timeout clears stale coordinates even on a connection that hangs.
  async function request(path = '', method = 'GET', body?: object) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(origin + path, {
        method,
        signal: controller.signal,
        credentials: 'omit',
        headers: {
          Authorization: 'Bearer ' + (session ? await session.access(controller.signal) : 'local-' + account),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(method === 'POST'
            ? {
                'Idempotency-Key':
                  'map-' +
                  Date.now() +
                  '-' +
                  Math.random().toString(36).slice(2),
              }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok)
        throw Error(
          res.status === 403
            ? 'Access denied. Map cleared.'
            : res.status === 409
              ? 'Share changed. Refreshing…'
              : 'Location unavailable. Map cleared.',
        );
      return res.status === 204 ? undefined : await res.json();
    } finally {
      clearTimeout(timer);
    }
  }
  useEffect(() => {
    if (liveMode) {
      if (liveSnapshot) {
        setData(liveSnapshot);
        own.current = liveSnapshot.shares.find(share => share.userId === session?.identity?.userId)?.id;
        setStatus('');
      }
      return;
    }
    const token = ++epoch.current;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next: Snapshot = await request();
        if (token !== epoch.current) return;
        own.current = next.shares.find(
          (s) => s.userId[0] === String(account),
        )?.id;
        setData(next);
        setStatus('');
      } catch (e) {
        if (token !== epoch.current) return;
        setData(empty);
        confirm(false);
        setStatus(e instanceof Error ? e.message : 'Map offline');
      }
      if (token === epoch.current) timer = setTimeout(read, 2000);
    }
    if (visible && !busy) void read();
    return () => {
      epoch.current++;
      clearTimeout(timer);
    };
  }, [visible, busy, revision, account, id, liveMode, liveSnapshot, session]);
  // Expired coordinates disappear even while the network is silent or disconnected.
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function run(action: () => Promise<void>) {
    epoch.current++;
    setBusy(true);
    say('');
    confirm(false);
    try {
      await action();
      if (liveMode) {
        const next: Snapshot = await request();
        setData(next);
        own.current = next.shares.find(share => share.userId === session?.identity?.userId)?.id;
      }
    } catch (e) {
      setData(empty);
      setStatus('Refreshing…');
      say(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
      refresh((n) => n + 1);
    }
  }
  const button = (label: string, action: () => Promise<void>) => (
    <Button label={label} disabled={busy} press={() => void run(action)} />
  );
  const pos = places[place];
  // Send one simulated point per explicit action. No background GPS collection.
  async function publish(share: string) {
    await request('/shares/' + share + '/point', 'PUT', {
      latitude: pos.latitude,
      longitude: pos.longitude,
      sequence: Date.now(),
      capturedAt: new Date().toISOString(),
    });
    say('Shared ' + pos.label);
  }
  const onVisibility = useCallback((on: boolean) => {
    if (!on) {
      epoch.current++;
      setData(empty);
      confirm(false);
      setStatus('Refreshing…');
      say('');
    }
    foreground(on);
  }, []);
  const markers = markersFor(data, clock, members?.length ? userId => memberName(members, userId) : undefined);
  return (
    <>
      <Line text="Group map · Simulated locations" />
      <MapView
        markers={visible ? markers.filter(inside) : []}
        foreground={onVisibility}
      />
      {visible && (
        <>
          <Line
            text={
              status ||
              (markers.length
                ? 'Blue · member     Orange · pin'
                : 'No visible points or pins')
            }
          />
          {markers.map((m) => (
            <Line
              key={m.key}
              text={
                (m.pin ? 'Pin · ' : '') +
                m.label +
                (inside(m) ? '' : ' · outside demo park')
              }
            />
          ))}
          {message && <Line text={message} />}
          {own.current &&
            button('Stop sharing', async () => {
              await request('/shares/' + own.current, 'DELETE');
              own.current = undefined;
              setData(empty);
              say('Sharing stopped');
            })}
          {!status && (
            <>
              <Line text={'Selected · ' + pos.label} />
              {places.map((p, i) => (
                <Button
                  key={p.label}
                  label={p.label}
                  disabled={busy || place === i}
                  press={() => {
                    choose(i);
                    confirm(false);
                  }}
                />
              ))}
              {own.current ? (
                button('Send selected point', () => publish(own.current!))
              ) : consent ? (
                <>
                  <Line
                    text={
                      'Share ' +
                      pos.label +
                      ' with this group for 60 seconds? No GPS is used.'
                    }
                  />
                  {button('Confirm sharing', async () => {
                    const share: Share = await request('/shares', 'POST', {
                      durationSeconds: 60,
                    });
                    own.current = share.id;
                    await publish(share.id);
                  })}
                  <Button
                    label="Cancel"
                    disabled={busy}
                    press={() => confirm(false)}
                  />
                </>
              ) : (
                <Button
                  label="Share demo point"
                  disabled={busy}
                  press={() => confirm(true)}
                />
              )}
              {button('Post group pin at ' + pos.label, async () => {
                await request('/pins', 'POST', pos);
                say('Pin posted. Pins expire separately.');
              })}
            </>
          )}
        </>
      )}
    </>
  );
}
