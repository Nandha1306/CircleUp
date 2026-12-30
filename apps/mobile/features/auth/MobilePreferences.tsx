import React, { useEffect, useMemo, type RefObject } from 'react';
import { Switch, Text, View } from 'react-native';
import { settingsText, type PreferencesApi } from '../../../../packages/notifications/preferences';
import { usePreferences } from '../../../../packages/notifications/usePreferences';
import { memberControls } from '../../MemberControls';
import { ApiError, createMobileApi } from './api';
import type { LoginController } from './controller';

const { Button, Line } = memberControls;

// The same values as `colours` in phoneUi, which this screen's test cannot load.
const heading = { color: '#17192f' };
const note = { color: '#5a5e72', lineHeight: 21 };

/** Use only the safe messages of our own API client. */
function explain(error: unknown) {
  return error instanceof ApiError ? error.message : 'Check your connection and sign-in, then retry.';
}

/** The phone's notification settings, opened from the notifications screen. */
export function MobilePreferences({
  controller,
  baseUrl,
  close,
  saving,
}: {
  controller: LoginController;
  baseUrl: string;
  close: () => void;
  /** Set while a save is on its way, so Android Back waits for it too. */
  saving: RefObject<boolean>;
}) {
  const epoch = controller.sessionEpoch;

  const api = useMemo<PreferencesApi>(() => {
    const client = createMobileApi(baseUrl);

    /** Get the token, but never use one member's screen with another member's session. */
    async function access() {
      const token = await controller.accessToken();
      if (controller.sessionEpoch !== epoch) throw new Error('Session changed');

      return token;
    }

    return {
      read: async () => client.preferences(await access()),
      save: async preferences => client.savePreferences(await access(), preferences),
      circles: async cursor => client.groups(await access(), cursor),
    };
  }, [baseUrl, controller, epoch]);

  const form = usePreferences(api, explain);

  // Leaving during a save and coming back could show the old choices, and save them again.
  useEffect(() => {
    saving.current = form.saving;

    return () => {
      saving.current = false;
    };
  }, [form.saving, saving]);

  /** One labelled on/off row. */
  function choice(label: string, value: boolean, change: (on: boolean) => void, locked = false) {
    return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48, borderTopWidth: 1, borderColor: '#e2e3ea' }}>
      <Text style={[heading, { flex: 1, fontSize: 16 }]}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={form.busy || locked}
        onValueChange={change}
      />
    </View>;
  }

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={[heading, { fontSize: 26, fontWeight: '700' }]}>
      Notification settings
    </Text>
    <Button label="Back to notifications" press={close} disabled={form.saving} />
    {form.settings && <>
      {form.settings.lockedByParent && <Text accessibilityLiveRegion="polite" style={note}>
        Locked by your parent. Email and push preferences stay on; device permission and delivery still depend on each service.
      </Text>}
      {choice('Email', form.settings.preferences.email, on => form.setChannel('email', on), form.settings.lockedByParent)}
      <Text style={note}>{settingsText.email}</Text>
      {choice('Browser and phone notices', form.settings.preferences.push, on => form.setChannel('push', on), form.settings.lockedByParent)}
      <Text style={note}>{settingsText.push}</Text>
      <Text accessibilityRole="header" style={[heading, { fontSize: 18, fontWeight: '600' }]}>
        Mute circles
      </Text>
      <Text style={note}>{settingsText.mute}</Text>
      {!form.settings.circles.length && <Text style={note}>No circles available.</Text>}
      {form.settings.circles.map(circle => <React.Fragment key={circle.id}>
        {choice(
          `Mute ${circle.name}`,
          form.settings!.preferences.mutedGroupIds.includes(circle.id),
          muted => form.setCircleMuted(circle.id, muted),
        )}
      </React.Fragment>)}
      {!!form.unlisted && <Text style={note}>{form.unlisted}</Text>}
      <Button label="Save settings" press={() => void form.save()} disabled={form.busy} />
    </>}
    <Line text={form.saving ? 'Saving…' : form.busy ? 'Loading your settings…' : form.message} />
    {!form.settings && !form.busy && <Button
      label="Try again"
      press={() => void form.load()}
      disabled={false}
    />}
  </View>;
}
