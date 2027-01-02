import React, { useCallback, useEffect, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { colours, Pill } from '../shell/phoneUi';
import { invitationFromUrl } from './invite-links';

export interface PendingInvitation { token: string; request: number }

/** Own cold/warm invite URLs in memory, including while the member signs in. */
export function useInvitationLink() {
  const [pending, setPending] = useState<PendingInvitation>();
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    let alive = true;
    const receive = (url: string | null | undefined) => {
      if (!alive || !url || (!url.startsWith('circleup:') && !url.startsWith('https:'))) return;
      const token = invitationFromUrl(url);
      setInvalid(!token);
      setPending(token ? { token, request: Date.now() } : undefined);
    };
    const subscription = Linking.addEventListener('url', event => receive(event.url));
    void Linking.getInitialURL().then(receive).catch(() => { if (alive) setInvalid(true); });
    return () => { alive = false; subscription.remove(); };
  }, []);
  const clear = useCallback(() => { setPending(undefined); setInvalid(false); }, []);
  return { pending, invalid, clear };
}

/** No token is rendered here or persisted; the normal Groups preview owns acceptance. */
export function InvitationLinkNotice({ invalid, dismiss }: { invalid: boolean; dismiss(): void }) {
  if (!invalid) return null;
  return <View style={styles.notice}>
    <Text accessibilityRole="alert" style={styles.noticeText}>This invitation link is invalid.</Text>
    <Pill tone="grey" label="Dismiss invalid invitation" press={dismiss} />
  </View>;
}

const styles = StyleSheet.create({
  notice: { backgroundColor: colours.yellow, borderRadius: 18, padding: 16, margin: 16, gap: 12 },
  noticeText: { color: colours.navy },
});
