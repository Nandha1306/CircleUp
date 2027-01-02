import React, { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { memberName, type NamedMember } from '../member-ui/names';
import { useWorkspaceHold } from '../member-ui/hold';
import type { MemberSessionAccess } from '../member-ui/session';
import { SharingController, type LocationBridge } from './sharing';
import { LocationClient } from './client';
import { readSpot } from './spot';
import { geographicMarkersFor } from './geographic';
import type { MapProps, Snapshot } from './model';
import { InlineDetailPanel, type DetailPanelComponent } from '../member-ui/DetailPanel';

/** Each app supplies its own way of reading the device location. */
export type LocationBridgeFactory = (failure: (message: string) => void) => LocationBridge;

/** Optional platform layout for the existing map, status and sharing controls. */
export type LocationLayoutProps = { intro: ReactNode; map: ReactNode; details: ReactNode; controls: ReactNode };

/** What the live map needs from the circles screen. */
export type LiveLocationProps = {
  id: string;
  session: MemberSessionAccess;
  locationOrigin?: string;
  MapView: ComponentType<MapProps>;
  Line: ComponentType<{ text: string }>;
  Button: ComponentType<{ label: string; press(): void; disabled: boolean }>;
  locationBridge?: LocationBridgeFactory;
  arrivalAlerts?: boolean;
  liveSnapshot?: Snapshot;
  members?: NamedMember[];
};

const noMembers: NamedMember[] = [];
const empty: Snapshot = { shares: [], pins: [] };

/** A signed-in view never acquires a position until its explicit confirmation action. */
export function LiveLocation({
  id,
  session,
  members = noMembers,
  locationOrigin = '',
  MapView,
  Line,
  Button,
  locationBridge,
  arrivalAlerts = false,
  liveSnapshot,
}: LiveLocationProps) {
  const [data, setData] = useState<Snapshot>(empty);
  const [status, setStatus] = useState('Loading group locations…');
  const [message, say] = useState('');
  const [consent, confirm] = useState(false);
  // Both fit the server's default limit of 15 minutes; a lower admin limit is refused by the server.
  const [seconds, setSeconds] = useState(120);
  const [spotConsent, confirmSpot] = useState(false);
  const [arrivalPinId, selectArrivalPin] = useState('');
  const [arrivalConsent, confirmArrival] = useState(false);
  const [arrivalAlertShareId, setArrivalAlertShareId] = useState('');
  const [visible, setVisible] = useState(true);
  const [clock, tick] = useState(Date.now());
  const [state, setState] = useState<SharingController['state']>('stopped');
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const epoch = useRef(0);

  // A failed stop is held too, so its retry button is not thrown away.
  useWorkspaceHold(state !== 'stopped', 'You are sharing your location.');

  // A new client and controller for each group and login.
  const runtime = useMemo(() => {
    const client = new LocationClient(id, locationOrigin, session);
    let controller: SharingController | undefined;

    if (locationBridge) {
      const bridge = locationBridge(message => {
        if (alive.current) say(message);
        void controller?.stop();
      });

      controller = new SharingController(bridge, client, true);
    }

    return { client, controller };
  }, [id, locationOrigin, session, locationBridge]);

  /** End collection on this device and cancel the share on the server. */
  const stop = useCallback(async () => {
    confirm(false);
    confirmArrival(false);
    await runtime.controller?.stop();
    setArrivalAlertShareId('');
    if (alive.current) setState(runtime.controller?.state ?? 'stopped');
  }, [runtime]);

  // Revoke the authenticated server share before logout makes its access token unusable.
  useEffect(() => session.onBeforeLogout?.(stop), [session, stop]);

  // Leaving the screen closes the client and stops sharing.
  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
      ++epoch.current;
      runtime.client.close();
      void runtime.controller?.stop();
    };
  }, [runtime]);

  // Twice a second: expire old positions and re-check the location permission.
  useEffect(() => {
    const timer = setInterval(() => {
      tick(Date.now());

      if (runtime.controller) {
        setState(runtime.controller.state);
        void runtime.controller.checkPermission();
      }
    }, 500);

    return () => clearInterval(timer);
  }, [runtime]);

  useEffect(() => {
    if (visible && liveSnapshot) {
      ++epoch.current;
      setData(liveSnapshot);
      setStatus('');
    }
  }, [liveSnapshot, visible]);

  // Poll the group's locations every two seconds while the page is visible.
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;

    /** Read the snapshot. Lost access clears the map; an outage keeps the last one. */
    async function read() {
      const version = ++epoch.current;

      try {
        const next = await runtime.client.read();
        if (disposed || version !== epoch.current) return;
        setData(next);
        setStatus('');
      } catch (error) {
        if (disposed || version !== epoch.current) return;

        // Positions expire by their own clock, so an old map never shows as live for long.
        if (![401, 403, 404].includes((error as { status?: number }).status ?? 0)) {
          setStatus('Reconnecting. Showing the last positions received.');
          return;
        }

        setData(empty);
        setStatus('Location unavailable or access changed. Map cleared.');
        confirm(false);
        await stop();
      } finally {
        if (!disposed) timer = setTimeout(() => void read(), 2000);
      }
    }

    void read();

    return () => {
      disposed = true;
      ++epoch.current;
      clearTimeout(timer);
    };
  }, [runtime, visible, stop]);

  /** Hiding the page clears the map and stops sharing. */
  const foreground = useCallback(
    (on: boolean) => {
      if (!on) {
        ++epoch.current;
        setData(empty);
        setStatus('Refreshing group locations…');
        confirm(false);
        confirmSpot(false);
        void stop();
      }

      setVisible(on);
    },
    [stop],
  );

  /** Drop one pin where the member is now, without starting a live share. */
  async function sendSpot() {
    if (!spotConsent || !locationBridge || busy) return;
    confirmSpot(false);
    setBusy(true);
    say('');

    try {
      const point = await readSpot(locationBridge(say));
      // Leaving or hiding the page withdraws the agreement.
      if (!alive.current || document.visibilityState !== 'visible') return;
      await runtime.client.pin({ latitude: point.latitude, longitude: point.longitude });
      if (alive.current) say('Your spot was sent. It stays on the map until the pin expires.');
    } catch {
      if (alive.current) say('Could not send your spot.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  /** Start one timed share after the member confirms. */
  async function start() {
    if (!consent || !runtime.controller || busy) return;
    const selectedPin = data.pins.find(
      pin => pin.id === arrivalPinId && Date.parse(pin.expiresAt) > Date.now(),
    );
    if (arrivalConsent && !selectedPin) {
      say('Choose a current saved pin before enabling an arrival alert.');
      return;
    }

    const alertConsent = arrivalConsent;
    setBusy(true);
    confirm(false);
    confirmArrival(false);
    say('');

    try {
      const share = await runtime.controller.start(
        id,
        seconds,
        false,
        true,
        alertConsent && selectedPin ? { pinId: selectedPin.id, consent: true } : undefined,
      );

      if (alive.current && runtime.controller.state === 'sharing') {
        if (alertConsent && selectedPin && share) {
          setArrivalAlertShareId(share.id);
          say('Sharing for up to ' + seconds / 60 + ' minutes with an arrival alert for ' +
            (selectedPin.position.label || 'Saved pin') + '.');
        } else {
          say('Sharing your location for up to ' + seconds / 60 + ' minutes.');
        }
      }
    } catch (error) {
      if (alive.current) {
        const status = (error as { status?: number }).status;
        if (alertConsent && status === 404) {
          selectArrivalPin('');
          say('The saved pin or group is no longer available. Refresh the map and confirm again.');
        } else if (status === 400) {
          say('Sharing could not start. Check the duration and saved pin, then confirm again.');
        } else say(error instanceof Error ? error.message : 'Location permission is required.');
      }
    } finally {
      if (alive.current) {
        setState(runtime.controller.state);
        setBusy(false);
      }
    }
  }

  /** Stop sharing, also when the share was started before this page was opened. */
  async function end() {
    setBusy(true);

    try {
      await stop();
      const previous = data.shares.find(share => share.userId === session.identity?.userId);

      if (previous) await runtime.client.stop(id, previous.id);
      setArrivalAlertShareId('');
      ++epoch.current;
      const next = await runtime.client.read();

      if (alive.current) {
        setData(next);

        say(
          runtime.controller?.state === 'stop-pending'
            ? 'Collection stopped where possible. Retry Stop sharing to confirm server cancellation.'
            : 'Sharing stopped.',
        );
      }
    } catch {
      if (alive.current) {
        setData(empty);
        say('Stop confirmation pending. Retry Stop sharing.');
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const identity = session.identity?.userId;

  const labels = Object.fromEntries(
    members.map(member => [member.userId, memberName(members, member.userId)]),
  );

  // The member list can still be loading, so the reader's own marker is named separately.
  if (identity) labels[identity] = 'You';
  // Background timers may be throttled; resuming must use the current deadline.
  const displayTime = Math.max(clock, Date.now());
  const markers = visible ? geographicMarkersFor(data, displayTime, labels) : [];

  const ownShare = data.shares.find(share => share.userId === identity && Date.parse(share.endsAt) > displayTime);
  const sharing = state !== 'stopped' || !!ownShare;

  const ownPoint =
    ownShare && Date.parse(ownShare.latestPointExpiresAt ?? '') > displayTime ? ownShare.latestPoint : undefined;
  const selectedArrivalPin = data.pins.find(
    pin => pin.id === arrivalPinId && Date.parse(pin.expiresAt) > displayTime,
  );
  const activeArrivalLabel =
    ownShare?.arrivalAlert?.label ||
    (arrivalAlertShareId ? selectedArrivalPin?.position.label || 'Saved pin' : '');
  const revokableAlertId = arrivalAlertShareId || (ownShare?.arrivalAlert ? ownShare.id : '');
  const ConsentPanel = (MapView as typeof MapView & { LocationConsent?: DetailPanelComponent }).LocationConsent;
  const ConsentFrame = ConsentPanel ?? InlineDetailPanel;
  const closeConsent = () => { if (!busy) { confirm(false); confirmSpot(false); confirmArrival(false); } };
  const choices = <>
    {[120, 900].map(choice => <Button key={choice}
      label={`${seconds === choice ? '✓ ' : ''}Share for ${choice / 60} minutes`}
      press={() => setSeconds(choice)} disabled={!!status || sharing || busy} />)}
    <Button label="Share my real location" press={() => confirm(true)} disabled={!!status || sharing || busy} />
    <Button label="Send my spot once" press={() => confirmSpot(true)} disabled={!!status || sharing || busy} />
  </>;

  const intro = <>
    <Line text="Group location map · Your location is shared only after you confirm." />
    {data.school && <Line text="This is a school class. Only the teacher sees what students share here. Under 18, a parent must agree first." />}
    <Line
      text="Map tiles come from OpenFreeMap. The provider can see the area you view, but receives no group credentials or member markers."
    />
  </>;
  const details = <>
    <Line
      text={
        status ||
        (markers.length ? 'Blue · member     Orange · pin' : 'No current shared positions or pins.')
      }
    />
    {markers.map(marker => <Line key={marker.key} text={(marker.pin ? 'Pin · ' : '') + marker.label} />)}
    {message && <Line text={message} />}
  </>;
  const controls = <>
    {visible && runtime.controller && <>
      <Line
        text={
          state === 'sharing'
            ? 'Location sharing is on.'
            : state === 'starting'
              ? 'Waiting for location permission or a position…'
              : state === 'stop-pending'
                ? 'Stop confirmation pending.'
                : 'Location sharing is off.'
        }
      />
      {ConsentPanel && <div className="live-location-choices">{choices}</div>}
      {sharing || busy
        ? <Button label="Stop sharing" press={() => void end()} disabled={false} />
        : consent ? <ConsentFrame title="Share your location?" open onClose={closeConsent}>
        <Line
          text={`Share your device location with ${data.school ? 'the teacher of this class' : 'current members of this group'} for up to ${seconds / 60} minutes? Sharing stops when you close this circle or hide the app. You can stop at any time.`}
        />
        {arrivalAlerts && !data.school && <fieldset>
          <legend>Optional arrival alert</legend>
          <label>
            Saved pin
            <select
              value={arrivalPinId}
              disabled={busy}
              onChange={event => {
                selectArrivalPin(event.target.value);
                confirmArrival(false);
              }}
            >
              <option value="">No arrival alert</option>
              {data.pins
                .filter(pin => Date.parse(pin.expiresAt) > displayTime)
                .map(pin => (
                  <option key={pin.id} value={pin.id}>
                    {pin.position.label || 'Saved pin'}
                  </option>
                ))}
            </select>
          </label>
          {arrivalPinId && !selectedArrivalPin && <Line text="This saved pin is no longer current. Choose another pin or turn off the arrival alert." />}
          <label>
            <input
              type="checkbox"
              checked={arrivalConsent}
              disabled={busy || !selectedArrivalPin}
              onChange={event => confirmArrival(event.target.checked)}
            />
            I agree to notify eligible members when I arrive at this pin.
          </label>
          {arrivalConsent && selectedArrivalPin && <Line
            text={`Arrival alert for ${selectedArrivalPin.position.label || 'Saved pin'}: other current eligible members of this circle may receive one in-app inbox notice unless they muted this circle. The notice contains no location coordinates.`}
          />}
        </fieldset>}
        <Button
          label="Confirm real location sharing"
          press={() => void start()}
          disabled={busy || !!status || (!!arrivalPinId && !selectedArrivalPin) || (arrivalConsent && !selectedArrivalPin)}
        />
        <Button
          label="Cancel location sharing"
          press={() => {
            confirm(false);
            confirmArrival(false);
          }}
          disabled={busy}
        />
      </ConsentFrame> : spotConsent ? <ConsentFrame title="Send your spot once?" open onClose={closeConsent}>
        <Line
          text={`Send your current spot once to ${data.school ? 'the teacher of this class' : 'current members of this group'}? It stays on the map until the pin expires.`}
        />
        <Button label="Confirm send my spot" press={() => void sendSpot()} disabled={busy || !!status} />
        <Button label="Keep my spot private" press={() => confirmSpot(false)} disabled={busy} />
      </ConsentFrame> : !ConsentPanel ? choices : null}
      {arrivalAlerts && revokableAlertId && activeArrivalLabel && <>
        <Line
          text={`Arrival alert for ${activeArrivalLabel}. Other current eligible members of this circle may receive one in-app notice unless they muted it.`}
        />
        <Button
          label="Revoke arrival alert"
          disabled={busy}
          press={() => {
            setBusy(true);
            void runtime.client
              .revokeArrivalAlert(id, revokableAlertId)
              .then(() => {
                if (alive.current) {
                  setArrivalAlertShareId('');
                  setData(previous => ({ ...previous, shares: previous.shares.map(share =>
                    share.id === revokableAlertId ? { ...share, arrivalAlert: undefined } : share) }));
                  say('Arrival alert revoked. Location sharing remains active.');
                }
              })
              .catch(() => {
                if (alive.current) say('Could not confirm arrival alert revocation.');
              })
              .finally(() => {
                if (alive.current) setBusy(false);
              });
          }}
        />
      </>}
      {ownPoint && <>
        <Line text="A pin is separate from live sharing and remains until its own expiry." />
        <Button
          label="Pin my shared position"
          disabled={busy || !!status}
          press={() => {
            setBusy(true);

            void runtime.client
              .pin({ latitude: ownPoint.latitude, longitude: ownPoint.longitude })
              .then(() => {
                if (alive.current) say('Pin posted. It expires separately from sharing.');
              })
              .catch(() => {
                if (alive.current) say('Could not post the pin.');
              })
              .finally(() => {
                if (alive.current) setBusy(false);
              });
          }}
        />
      </>}
    </>}
  </>;
  const map = <MapView mode="real" foreground={foreground} markers={markers} />;
  const Layout = (MapView as typeof MapView & { LocationLayout?: ComponentType<LocationLayoutProps> }).LocationLayout;
  return Layout ? <Layout intro={intro} map={map} details={details} controls={controls} /> : <>{intro}{map}{details}{controls}</>;
}
