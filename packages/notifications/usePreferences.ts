import { useEffect, useRef, useState } from 'react';
import {
  checkPreferences,
  loadSettings,
  setMuted,
  unlistedMutedText,
  type LoadedSettings,
  type NotificationPreferences,
  type PreferencesApi,
} from './preferences';

/**
 * Load, change and save notification settings for one signed-in member.
 * `settings` stays undefined until a load succeeds, so there is nothing to save before that.
 * Keep `api` stable between renders: a new one means a new session and starts over.
 */
export function usePreferences(api: PreferencesApi, explain: (error: unknown) => string) {
  const [settings, setSettings] = useState<LoadedSettings>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  // Each load gets a new number. Answers that carry an old number are dropped.
  const visit = useRef(0);
  // State changes only on the next draw, so a ref is what stops a fast second press.
  const saving = useRef(false);

  /** Read the saved choices again, hiding the form until they arrive. */
  async function load() {
    const current = ++visit.current;

    saving.current = false;
    setSettings(undefined);
    setBusy(true);
    setMessage('');

    try {
      const loaded = await loadSettings(api);
      if (current === visit.current) setSettings(loaded);
    } catch (error) {
      if (current !== visit.current) return;
      setMessage(`Your settings did not load, so they cannot be changed. ${explain(error)}`);
    } finally {
      if (current === visit.current) setBusy(false);
    }
  }

  useEffect(() => {
    void load();

    return () => {
      visit.current++;
    };
  }, [api]);

  /** Put changed choices on the screen. Nothing is sent until save. */
  function change(preferences: NotificationPreferences) {
    if (!settings || saving.current) return;

    setSettings({ ...settings, preferences });
    setMessage('');
  }

  /** Send the complete choices, then show what the server stored. */
  async function save() {
    if (!settings || saving.current) return;

    const current = visit.current;

    saving.current = true;
    setBusy(true);
    setMessage('');

    try {
      const preferences = checkPreferences(await api.save(settings.preferences));
      if (current !== visit.current) return;

      setSettings({ ...settings, preferences });
      setMessage('Settings saved.');
    } catch (error) {
      if (current === visit.current) setMessage(`Your changes were not confirmed. ${explain(error)}`);
    } finally {
      if (current === visit.current) {
        saving.current = false;
        setBusy(false);
      }
    }
  }

  return {
    settings,
    busy,
    message,
    unlisted: settings ? unlistedMutedText(settings) : '',
    load,
    save,

    /** Turn email or browser notices on or off. */
    setChannel(channel: 'email' | 'push', on: boolean) {
      if (settings) change({ ...settings.preferences, [channel]: on });
    },

    /** Mute or unmute one listed circle. */
    setCircleMuted(circleId: string, muted: boolean) {
      if (settings) change(setMuted(settings.preferences, circleId, muted));
    },
  };
}
