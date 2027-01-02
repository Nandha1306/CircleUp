import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import * as Network from 'expo-network';
import { colours } from './phoneUi';

/** Only an explicit device connectivity result can show the offline notice. */
export function connectionStatus(state: Network.NetworkState): 'online' | 'offline' | 'unknown' {
  if (state.type === Network.NetworkStateType.UNKNOWN) return 'unknown';
  if (state.type === Network.NetworkStateType.NONE || state.isConnected === false || state.isInternetReachable === false) {
    return 'offline';
  }
  if (state.isConnected === true || state.isInternetReachable === true) return 'online';
  return 'unknown';
}

/** Keep the application mounted while showing device connectivity hints. */
export function OfflineHost({ children }: { children: ReactNode }) {
  const [offline, setOffline] = useState(false);
  const check = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let eventVersion = 0;
    let readVersion = 0;

    /** Ignore an old read when a newer read or network event has arrived. */
    function read() {
      if (!alive) return;
      const event = eventVersion;
      const request = ++readVersion;
      void Network.getNetworkStateAsync().then(state => {
        if (alive && request === readVersion && event === eventVersion) setOffline(connectionStatus(state) === 'offline');
      }).catch(() => {
        if (alive && request === readVersion && event === eventVersion) setOffline(false);
      });
    }

    check.current = read;
    const network = Network.addNetworkStateListener(state => {
      if (!alive) return;
      eventVersion++;
      setOffline(connectionStatus(state) === 'offline');
    });
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') read();
    });
    read();

    return () => {
      alive = false;
      check.current = () => {};
      network.remove();
      app.remove();
    };
  }, []);

  return <View style={styles.root}>
    <View style={styles.content}>{children}</View>
    {offline && <SafeAreaView style={styles.notice}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.title}>You’re offline</Text>
      <Text style={styles.text}>Your current drafts stay here. Reconnect, then press Send or retry the action. Messages do not send automatically.</Text>
      <Pressable accessibilityRole="button" onPress={() => check.current()} style={styles.button}>
        <Text style={styles.link}>Check connection</Text>
      </Pressable>
    </SafeAreaView>}
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flex: 1 },
  notice: { backgroundColor: '#fff3e8', borderTopWidth: 1, borderTopColor: '#e8c5ab', paddingHorizontal: 16, gap: 4 },
  title: { color: colours.navy, fontWeight: '700', fontSize: 16 },
  text: { color: colours.muted, fontSize: 13, lineHeight: 19 },
  button: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  link: { color: colours.link, fontWeight: '600', textDecorationLine: 'underline' },
});
