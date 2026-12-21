import React, { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import type { createNativeSharing } from './native';

export function LocationScreen({sharing, group, name}: {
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

  useEffect(() => {
    alive.current = true;
    async function check() {
      try { await sharing.check(); }
      catch { if (alive.current) setError('Sharing stopped. Check location permission.'); }
      if (alive.current) setState(sharing.state());
    }
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') void check();
      else void sharing.backgrounded().then(() => {
        if (alive.current) setState(sharing.state());
      });
    });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void check(); }, 2000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      subscription.remove();
      // Leaving a group/tab invalidates callbacks immediately; cancellation can
      // finish in the application-scoped runtime after this screen unmounts.
      void sharing.stop().catch(() => {});
    };
  }, [sharing, group]);

  async function start() {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await sharing.start(group, seconds, background); }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : 'Cannot start sharing.'); }
    finally { if (alive.current) { setBusy(false); setState(sharing.state()); } }
  }
  async function stop() {
    setBusy(true);
    try { await sharing.stop(); setError(''); }
    catch { if (alive.current) setError('Collection stop needs confirmation. Retry Stop sharing.'); }
    finally { if (alive.current) { setBusy(false); setState(sharing.state()); } }
  }
  function confirm() {
    Alert.alert('Share your location?',
      `Share your current location with ${name} for ${seconds / 60} minute${seconds === 60 ? '' : 's'}? ` +
      (background ? 'Sharing continues when the app is in the background, with a visible notification. Android may open Settings to request background permission.' : 'Sharing stops when you leave the app.') +
      ' You can stop at any time.',
      [{text: 'Cancel', style: 'cancel'}, {text: 'Continue', onPress: () => { void start(); }}]);
  }
  return <View style={styles.card}>
    <Text style={styles.title}>Share your location</Text>
    <Text style={styles.body}>Let your group know where you are, for a little while.</Text>
    {!sharing.enabled && <Text style={styles.body}>Location sharing is not connected yet. Your location is not being collected.</Text>}
    <Text accessibilityLiveRegion="polite">{state === 'sharing' ? 'Sharing is on' : state === 'stop-pending' ? 'Stop confirmation pending' : state === 'starting' ? 'Starting…' : 'Sharing is off'}</Text>
    <Text style={styles.label}>Duration</Text>
    <View style={styles.row}>{[60, 300].map(duration => <Pressable key={duration}
      accessibilityRole="radio" accessibilityState={{checked: seconds === duration, disabled: busy || state !== 'stopped'}}
      disabled={busy || state !== 'stopped'} onPress={() => setSeconds(duration)}
      style={[styles.choice, seconds === duration && styles.selected]}>
      <Text>{duration / 60} minute{duration === 60 ? '' : 's'}</Text>
    </Pressable>)}</View>
    <View style={styles.row}><Text style={styles.body}>Continue in background</Text><Switch
      accessibilityLabel="Continue location sharing in background" value={background}
      disabled={busy || state !== 'stopped'} onValueChange={setBackground}/></View>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {state === 'stopped' ? <Pressable accessibilityRole="button" disabled={busy || !sharing.enabled}
      style={[styles.button, (!sharing.enabled || busy) && styles.dim]} onPress={confirm}>
      <Text style={styles.buttonText}>Start sharing</Text>
    </Pressable> : <Pressable accessibilityRole="button" disabled={busy} style={styles.button} onPress={() => { void stop(); }}>
      <Text style={styles.buttonText}>{busy ? 'Please wait…' : 'Stop sharing'}</Text>
    </Pressable>}
  </View>;
}
const styles = StyleSheet.create({
  card: {backgroundColor: 'white', borderWidth: 1, borderColor: '#DCE5F0', borderRadius: 18, padding: 22, gap: 16},
  title: {fontSize: 24, fontWeight: '700', color: '#16324F'},
  body: {color: '#586B80', lineHeight: 22, flexShrink: 1}, label: {fontWeight: '600'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 14},
  choice: {padding: 12, borderWidth: 1, borderColor: '#DCE5F0', borderRadius: 10},
  selected: {backgroundColor: '#E3EEE7', borderColor: '#205B48'},
  button: {backgroundColor: '#205B48', borderRadius: 12, padding: 16, alignItems: 'center'},
  buttonText: {color: 'white', fontWeight: '600'}, dim: {opacity: 0.5}, error: {color: '#9E352D'},
});
