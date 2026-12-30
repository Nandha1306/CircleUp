import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { memberControls } from '../../MemberControls';
import { colours, StateView } from '../shell/phoneUi';
import { createMobileApi, type OwnProfile } from './api';
import type { LoginController } from './controller';

/** The phone profile screen: who is signed in, with the display name editable. */
export function MobileProfile({ controller, baseUrl }: { controller: LoginController; baseUrl: string }) {
  const api = useMemo(() => createMobileApi(baseUrl), [baseUrl]);
  const [profile, setProfile] = useState<OwnProfile>();
  const [name, setName] = useState('');
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const epoch = controller.sessionEpoch;

  /** Load the profile, or save a new name, ignoring answers that arrive after sign-out. */
  async function sync(displayName?: string) {
    const current = () => mounted.current && controller.sessionEpoch === epoch;
    setBusy(true);
    say('');

    try {
      const value = await api.profile(await controller.accessToken(), displayName);
      if (!current()) return;

      setProfile(value);
      setName(value.displayName);
      if (displayName !== undefined) say('Profile saved.');
    } catch {
      if (current()) say(displayName === undefined ? 'Profile unavailable.' : 'Could not save your profile.');
    } finally {
      if (current()) setBusy(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void sync();

    return () => {
      mounted.current = false;
    };
  }, [controller, epoch]);

  const { Button, Field, Line } = memberControls;

  return <View style={{ gap: 10 }}>
    <Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 18, fontWeight: '700' }}>
      Your profile
    </Text>
    {!profile && busy && <StateView state="loading" title="Loading your profile" />}
    {!profile && !busy && <StateView state="error" title="We couldn’t load your profile" onAction={() => void sync()} />}
    {profile && <>
      <Line text={profile.email + ' · ' + profile.region} />
      <Field label="Display name" value={name} change={value => setName(value.slice(0, 80))} />
      <Button label="Save name" disabled={busy || !name.trim()} press={() => void sync(name.trim())} />
      {message !== '' && <Line text={message} />}
    </>}
  </View>;
}
