import React, { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import type { createNativeSharing } from './native';
import { ShareConfirmation } from './confirmation';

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
  const [background, setBackground] = useState(false);
  const [seconds, setSeconds] = useState(60);
  const [state, setState] = useState(sharing.state());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const confirmation = useRef(new ShareConfirmation());
  const starting = useRef(false);

  useEffect(() => {
    alive.current = true;

    /** Re-check the permission and show the current sharing state. */
    async function check() {
      try {
        await sharing.check();
      } catch {
        if (alive.current) setError('Sharing stopped. Check location permission.');
      }

      if (alive.current) setState(sharing.state());
    }

    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') void check();
      else {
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

    return () => {
      alive.current = false;
      confirmation.current.cancel();
      clearInterval(timer);
      subscription.remove();
      // Leaving a group/tab invalidates callbacks immediately; cancellation can
      // finish in the application-scoped runtime after this screen unmounts.
      void sharing.stop().catch(() => {});
    };
  }, [sharing, group]);

  /** Start sharing with the chosen duration. */
  async function start() {
    if (!alive.current || AppState.currentState !== 'active' || starting.current) return;
    starting.current = true;
    setBusy(true);
    setError('');

    try {
      await sharing.start(group, seconds, background);
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : 'Cannot start sharing.');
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
    } catch {
      if (alive.current) setError('Collection stop needs confirmation. Retry Stop sharing.');
    } finally {
      if (alive.current) {
        setBusy(false);
        setState(sharing.state());
      }
    }
  }

  /** Ask the member to agree before any location is collected. */
  function confirm() {
    if (!alive.current || busy || !sharing.enabled) return;
    const ticket = confirmation.current.open(AppState.currentState === 'active');

    if (ticket === undefined) return;

    Alert.alert(
      'Share your location?',
      `Share your current location with ${name} for ${seconds / 60} minute${seconds === 60 ? '' : 's'}? ` +
        (background
          ? 'Sharing continues when the app is in the background, with a visible notification. Android may open Settings to request background permission.'
          : 'Sharing stops when you leave the app.') +
        ' You can stop at any time.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => confirmation.current.dismiss(ticket) },
        {
          text: 'Continue',
          onPress: () => {
            if (alive.current && confirmation.current.accept(ticket, AppState.currentState === 'active')) {
              void start();
            }
          },
        },
      ],
      { cancelable: true, onDismiss: () => confirmation.current.dismiss(ticket) },
    );
  }

  return <View style={styles.card}>
    <Text style={styles.title}>Share your location</Text>
    <Text style={styles.body}>Let your group know where you are, for a little while.</Text>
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
    <View style={styles.row}>
      <Text style={styles.body}>Continue in background</Text>
      <Switch
        accessibilityLabel="Continue location sharing in background"
        value={background}
        disabled={busy || state !== 'stopped'}
        onValueChange={setBackground}
      />
    </View>
    {error ? <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text> : null}
    {state === 'stopped' ? <Pressable
      accessibilityRole="button"
      disabled={busy || !sharing.enabled}
      style={[styles.button, (!sharing.enabled || busy) && styles.dim]}
      onPress={confirm}
    >
      <Text style={styles.buttonText}>Start sharing</Text>
    </Pressable> : <Pressable
      accessibilityRole="button"
      disabled={busy}
      style={styles.button}
      onPress={() => {
        void stop();
      }}
    >
      <Text style={styles.buttonText}>{busy ? 'Please wait…' : 'Stop sharing'}</Text>
    </Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#D8C7AD',
    borderRadius: 18,
    padding: 22,
    gap: 16,
  },
  title: { fontSize: 24, fontWeight: '700', color: '#181818' },
  body: { color: '#756F66', lineHeight: 22, flexShrink: 1 },
  label: { fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  choice: { padding: 12, borderWidth: 1, borderColor: '#D8C7AD', borderRadius: 10 },
  selected: { backgroundColor: '#EAE0D2', borderColor: '#181818' },
  button: { backgroundColor: '#181818', borderRadius: 12, padding: 16, alignItems: 'center' },
  buttonText: { color: 'white', fontWeight: '600' },
  dim: { opacity: 0.5 },
  error: { color: '#9E352D' },
});
