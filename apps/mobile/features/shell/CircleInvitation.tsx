import React from 'react';
import { ImageBackground, StyleSheet, Text, View } from 'react-native';
import type { InvitationCardProps } from '../../../../packages/groups-ui/MyInvites';
import { colours, Pill } from './phoneUi';

export function CircleInvitation({ invite, busy, accept, decline }: InvitationCardProps) {
  return <View style={styles.card}>
    {/* eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro bundles the static scene with the application. */}
    <ImageBackground source={require('../../../../assets/redesign/sunset.png')} style={styles.hero}>
      <Text style={styles.note}>You’re invited</Text>
      <Text accessibilityRole="header" style={styles.heading}>{invite.groupName}</Text>
    </ImageBackground>
    <View style={styles.body}>
      <Text style={styles.text}>Join your people in one circle. The circle’s joining rules apply.</Text>
      <Text style={styles.text}>Members see your name. Your location is shared only when you turn it on.</Text>
      <Pill label={'Accept invitation to ' + invite.groupName} disabled={busy} press={accept} />
      <Pill tone="grey" label={'Decline invitation to ' + invite.groupName} disabled={busy} press={decline} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: colours.border, borderRadius: 20, overflow: 'hidden', backgroundColor: '#fff' },
  hero: { minHeight: 210, padding: 20, gap: 12 },
  note: { color: '#fff', fontSize: 13 },
  heading: { color: '#fff', fontSize: 25, fontWeight: '700' },
  body: { padding: 20, gap: 12 },
  text: { color: colours.muted, fontSize: 14, lineHeight: 21 },
});
