import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { locationStartErrorMessage } from './controller';
import type { createNativeSharing } from './native';
import { ShareConfirmation } from './confirmation';
import {
  arrivalAlertDisclosure,
  arrivalAlertForSelection,
  type ArrivalAlertRequest,
} from './arrival-consent';
import type { SavedLocationPin } from './transport';

const PIN_REFRESH_MS = 10_000;

/** The Map tab: choose a duration, consent, and start or stop sharing your location. */
export function LocationScreen({
  sharing,
  group,
  name,
}: {
  sharing: ReturnType<typeof createNativeSharing>;
  group: string;
  name: string;
}) {
  const [wantsBackground, setWantsBackground] = useState(false);
  // Unknown until the server answers; background sharing waits for a clear "not a class".
  const [school, setSchool] = useState<boolean>();
  const background = wantsBackground && school === false;
  const [seconds, setSeconds] = useState(60);
  const [state, setState] = useState(sharing.state());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pins, setPins] = useState<SavedLocationPin[]>([]);
  const [pinsLoading, setPinsLoading] = useState(sharing.enabled);
  const [pinsError, setPinsError] = useState('');
  const [arrivalAlerts, setArrivalAlerts] = useState(false);
  const [selectedPinId, setSelectedPinId] = useState('');
  const alive = useRef(true);
  const pinGeneration = useRef(0);
  const pinReads = useRef(0);
  const confirmation = useRef(new ShareConfirmation());
  const starting = useRef(false);
  const selectedPin = pins.find(pin => pin.id === selectedPinId);
  const currentPins = useRef(pins);
  currentPins.current = pins;

  /** Read the active pins. A quiet read shows no loading text and keeps the old list when it fails. */
  const refreshPins = useCallback(async (quiet = false) => {
    // A quiet read must not replace a read that is still running, or a slow one would never finish.
    if (quiet && pinReads.current) return;
    const request = ++pinGeneration.current;
    if (!sharing.enabled) {
      setPinsLoading(false);
      return;
    }

    if (!quiet) {
      setPinsLoading(true);
      setPinsError('');
    }
    pinReads.current++;

    try {
      const { school: isClass, pins: saved } = await sharing.savedPins(group);
      // An arrival alert would tell the whole class, so a class offers none.
      const available = isClass ? [] : saved;
      if (!alive.current || request !== pinGeneration.current) return;

      setSchool(isClass);
      setPins(available);
      setPinsError('');
      setSelectedPinId(current =>
        current && available.some(pin => pin.id === current) ? current : '',
      );
      if (!available.length) setArrivalAlerts(false);
    } catch {
      if (!quiet && alive.current && request === pinGeneration.current) {
        setSchool(undefined);
        setPins([]);
        setSelectedPinId('');
        setArrivalAlerts(false);
        setPinsError('Saved pins could not be loaded. Arrival alerts are unavailable.');
      }
    } finally {
      pinReads.current--;
      if (alive.current && request === pinGeneration.current) setPinsLoading(false);
    }
  }, [sharing, group]);

  useEffect(() => {
    alive.current = true;

    /** Re-check permission and refresh active pins when the app returns. */
    async function check() {
      try {
        await sharing.check();
      } catch {
        if (alive.current) setError('Sharing stopped. Check location permission.');
      }

      if (alive.current) setState(sharing.state());
    }

    void refreshPins();
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') {
        void check();
        void refreshPins();
      } else {
        confirmation.current.cancel();

        void sharing
          .backgrounded()
          .then(() => {
            if (alive.current) setState(sharing.state());
          })
          .catch(() => {});
      }
    });

    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void check();
    }, 2000);

    // Somebody else can save or remove a pin while this screen is open.
    const pinTimer = setInterval(() => {
      if (AppState.currentState === 'active') void refreshPins(true);
    }, PIN_REFRESH_MS);

    return () => {
      alive.current = false;
      pinGeneration.current++;
      confirmation.current.cancel();
      clearInterval(timer);
      clearInterval(pinTimer);
      subscription.remove();
      // Leaving a group/tab invalidates callbacks immediately; cancellation can
      // finish in the application-scoped runtime after this screen unmounts.
      void sharing.stop().catch(() => {});
    };
  }, [sharing, group, refreshPins]);

  /** Start sharing with the chosen duration and optional, explicit alert consent. */
  async function start(arrivalAlert?: ArrivalAlertRequest) {
    if (!alive.current || AppState.currentState !== 'active' || starting.current) return;
    if (arrivalAlert && !currentPins.current.some(pin => pin.id === arrivalAlert.pinId && Date.parse(pin.expiresAt) > Date.now())) {
      setError('This saved pin is no longer current. Refresh pins and confirm again.');
      setSelectedPinId('');
      setArrivalAlerts(false);
      return;
    }
    starting.current = true;
    setBusy(true);
    setError('');
    setNotice('');

    try {
      await sharing.start(group, seconds, background, arrivalAlert);
      if (alive.current && sharing.state() === 'stopped') {
        setNotice('Sharing did not start. Tap Start sharing to confirm again.');
      }
    } catch (reason) {
      if (alive.current) setError(locationStartErrorMessage(reason));
    } finally {
      starting.current = false;

      if (alive.current) {
        setBusy(false);
        setState(sharing.state());
      }
    }
  }

  /** Stop sharing, asking for a retry if it cannot be confirmed. */
  async function stop() {
    setBusy(true);

    try {
      await sharing.stop();
      setError('');
      setNotice('');
      setArrivalAlerts(false);
      setSelectedPinId('');
    } catch {
      if (alive.current) setError('Collection stop needs confirmation. Retry Stop sharing.');
    } finally {
      if (alive.current) {
        setBusy(false);
        setState(sharing.state());
      }
    }
  }

  /** Revoke only arrival-alert consent while leaving location sharing active. */
  async function withdrawArrivalAlert() {
    setBusy(true);
    setError('');
    setNotice('');

    try {
      await sharing.revokeArrivalAlert();
      if (alive.current) {
        setArrivalAlerts(false);
        setSelectedPinId('');
        setNotice('Arrival alert consent withdrawn. Location sharing continues.');
      }
    } catch (reason) {
      if (alive.current) {
        setArrivalAlerts(sharing.arrivalAlertActive());
        if (!sharing.arrivalAlertActive()) setSelectedPinId('');
        setError(reason instanceof Error ? reason.message : 'Could not withdraw arrival-alert consent.');
      }
    } finally {
      if (alive.current) {
        setBusy(false);
        setState(sharing.state());
      }
    }
  }

  /** Ask first, then send where the member is now as a single pin. */
  function confirmSpot() {
    if (!alive.current || busy || !sharing.enabled) return;
    const ticket = confirmation.current.open(AppState.currentState === 'active');
    if (ticket === undefined) return;

    Alert.alert(
      'Send your spot once?',
      `Send your current spot to ${school ? 'the teacher of ' : ''}${name}? It stays on the map until the pin expires.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => confirmation.current.dismiss(ticket) },
        {
          text: 'Send my spot',
          onPress: () => {
            if (alive.current && confirmation.current.accept(ticket, AppState.currentState === 'active')) {
              void sendSpot();
            }
          },
        },
      ],
      { cancelable: true, onDismiss: () => confirmation.current.dismiss(ticket) },
    );
  }

  /** Post the pin and say whether it went. */
  async function sendSpot() {
    setBusy(true);
    setError('');
    setNotice('');

    try {
      await sharing.sendSpot(group);
      if (alive.current) {
        setNotice('Your spot was sent.');
        void refreshPins(true);
      }
    } catch {
      if (alive.current) setError('Could not send your spot.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  /** Ask the member to agree before any location is collected. */
  function confirm() {
    if (!alive.current || busy || !sharing.enabled) return;

    let arrivalAlert: ArrivalAlertRequest | undefined;
    try {
      arrivalAlert = arrivalAlertForSelection(arrivalAlerts, selectedPin?.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Choose an active saved pin.');
      return;
    }

    if (arrivalAlert && (pinsLoading || pinsError || !selectedPin)) {
      setError('Refresh the active saved pins before enabling arrival alerts.');
      return;
    }

    const active = AppState.currentState === 'active';
    const ticket = confirmation.current.open(active);
    if (ticket === undefined) return;

    const audience = arrivalAlert && selectedPin
      ? ' ' + arrivalAlertDisclosure(name, selectedPin.label)
      : '';
    const description =
      `Share your current location with ${school ? 'the teacher of ' : ''}${name} for ${seconds / 60} minute${seconds === 60 ? '' : 's'}? ` +
      (background
        ? 'Sharing continues when the app is in the background, with a visible notification. Android may open Settings to request background permission.'
        : 'Sharing stops when you leave the app.') +
      ' You can stop at any time.' +
      audience;

    Alert.alert(
      arrivalAlert ? 'Confirm arrival alert' : 'Share your location?',
      description,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => confirmation.current.dismiss(ticket) },
        {
          text: arrivalAlert ? 'Share and enable alert' : 'Continue',
          onPress: () => {
            if (alive.current && confirmation.current.accept(ticket, AppState.currentState === 'active')) {
              void start(arrivalAlert);
            }
          },
        },
      ],
      { cancelable: true, onDismiss: () => confirmation.current.dismiss(ticket) },
    );
  }

  const cannotStartAlert =
    arrivalAlerts && (pinsLoading || !!pinsError || !selectedPin);

  return <View style={styles.card}>
    <Text style={styles.title}>
      {state === 'sharing' ? 'You’re sharing live' : 'Share your location'}
    </Text>
    <Text style={styles.body}>
      {school
        ? 'This is a school class. Only the teacher sees where you are, and only while the app is open. Under 18, a parent must agree first.'
        : 'Let your group know where you are, for a little while.'}
    </Text>
    {!sharing.enabled && <Text style={styles.body}>
      Location sharing is not connected yet. Your location is not being collected.
    </Text>}
    <Text accessibilityLiveRegion="polite">
      {state === 'sharing'
        ? 'Sharing is on'
        : state === 'stop-pending'
          ? 'Stop confirmation pending'
          : state === 'starting'
            ? 'Starting…'
            : 'Sharing is off'}
    </Text>
    <Text style={styles.label}>Duration</Text>
    <View style={styles.row}>
      {[60, 300].map(duration => <Pressable
        key={duration}
        accessibilityRole="radio"
        accessibilityState={{ checked: seconds === duration, disabled: busy || state !== 'stopped' }}
        disabled={busy || state !== 'stopped'}
        onPress={() => setSeconds(duration)}
        style={[styles.choice, seconds === duration && styles.selected]}
      >
        <Text>
          {duration / 60} minute{duration === 60 ? '' : 's'}
        </Text>
      </Pressable>)}
    </View>
    {state === 'stopped' && <>
      <View style={styles.row}>
        <Text style={styles.body}>Continue in background</Text>
        <Switch
          accessibilityLabel="Continue location sharing in background"
          value={background}
          disabled={busy || school !== false}
          onValueChange={setWantsBackground}
        />
      </View>
      <View style={styles.row}>
        <Text style={styles.body}>Include an arrival alert</Text>
        <Switch
          accessibilityLabel="Include an arrival alert"
          value={arrivalAlerts}
          disabled={busy || pinsLoading || !!pinsError || (!arrivalAlerts && pins.length === 0)}
          onValueChange={enabled => {
            setArrivalAlerts(enabled);
            setError('');
            setNotice('');
            if (!enabled) setSelectedPinId('');
          }}
        />
      </View>
      {pinsLoading && <Text style={styles.body}>Loading active saved pins…</Text>}
      {pinsError ? <View>
        <Text accessibilityRole="alert" style={styles.error}>{pinsError}</Text>
        <Pressable
          accessibilityRole="button"
          disabled={pinsLoading}
          onPress={() => void refreshPins()}
        >
          <Text style={styles.link}>Retry loading saved pins</Text>
        </Pressable>
      </View> : null}
      {sharing.enabled && !school && !pinsLoading && !pinsError && pins.length === 0 && (
        <Text style={styles.body}>Save a pin in this circle before enabling an arrival alert.</Text>
      )}
      {arrivalAlerts && pins.length > 0 && <View>
        <Text style={styles.label}>Choose the fixed destination pin</Text>
        <ScrollView style={styles.pinList} nestedScrollEnabled>
          {pins.map(pin => <Pressable
            key={pin.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: selectedPinId === pin.id, disabled: busy || state !== 'stopped' }}
            disabled={busy || state !== 'stopped'}
            onPress={() => {
              setSelectedPinId(pin.id);
              setError('');
            }}
            style={[styles.pinChoice, selectedPinId === pin.id && styles.selected]}
          >
            <Text>{selectedPinId === pin.id ? '✓ ' : ''}{pin.label}</Text>
          </Pressable>)}
        </ScrollView>
        {selectedPin && <Text style={styles.body}>Selected destination: {selectedPin.label}</Text>}
        {cannotStartAlert && (
          <Text style={styles.body}>Choose an active saved pin before continuing.</Text>
        )}
      </View>}
    </>}
    {state !== 'stopped' && sharing.arrivalAlertActive() && <View>
      <Text style={styles.body}>Arrival-alert consent is active for this timed share; its destination is fixed.</Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        style={[styles.button, busy && styles.dim]}
        onPress={() => void withdrawArrivalAlert()}
      >
        <Text style={styles.buttonText}>Withdraw arrival-alert consent</Text>
      </Pressable>
    </View>}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text> : null}
    {state === 'stopped' ? <Pressable
      accessibilityRole="button"
      disabled={busy || !sharing.enabled || cannotStartAlert}
      style={[styles.button, (!sharing.enabled || busy || cannotStartAlert) && styles.dim]}
      onPress={confirm}
    >
      <Text style={styles.buttonText}>Start sharing</Text>
    </Pressable> : <Pressable
      accessibilityRole="button"
      disabled={busy}
      style={[styles.button, styles.stop, busy && styles.dim]}
      onPress={() => void stop()}
    >
      <Text style={styles.buttonText}>{busy ? 'Please wait…' : 'Stop sharing'}</Text>
    </Pressable>}
    {state === 'stopped' && <Pressable
      accessibilityRole="button"
      disabled={busy || !sharing.enabled}
      onPress={confirmSpot}
    >
      <Text style={styles.link}>Send my spot once</Text>
    </Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#e2e3ea',
    borderRadius: 28,
    padding: 22,
    gap: 16,
  },
  title: { fontSize: 24, fontWeight: '700', color: '#17192f' },
  body: { color: '#5a5e72', lineHeight: 22, flexShrink: 1 },
  label: { fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  choice: { padding: 12, paddingHorizontal: 18, borderWidth: 1, borderColor: '#8b8fa3', borderRadius: 22 },
  pinList: { maxHeight: 180 },
  pinChoice: { padding: 12, borderWidth: 1, borderColor: '#ffcc2f', borderRadius: 10, marginTop: 8 },
  selected: { backgroundColor: '#ffcc2f', borderColor: '#ffcc2f' },
  button: { backgroundColor: '#17192f', borderRadius: 26, padding: 16, alignItems: 'center' },
  stop: { backgroundColor: '#c62f26' },
  buttonText: { color: 'white', fontWeight: '600' },
  link: { color: '#17192f', fontWeight: '600', paddingTop: 8 },
  dim: { opacity: 0.5 },
  error: { color: '#9E352D' },
});
