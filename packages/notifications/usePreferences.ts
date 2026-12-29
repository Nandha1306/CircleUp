import { useEffect, useRef, useState } from 'react';
import {
  checkPreferences,
  hasChanges,
  keepChanges,
  loadSettings,
  setMuted,
  unlistedMutedText,
  type LoadedSettings,
  type NotificationPreferences,
  type PreferencesApi,
} from './preferences';

/** What the screen shows, with the choices the server last confirmed. */
type HeldSettings = LoadedSettings & {
  api: PreferencesApi;
  stored: NotificationPreferences;
};

/**
 * Load, change and save notification settings for one signed-in member.
 * `settings` stays undefined until a load succeeds, so there is nothing to save before that.
 * Every time `visible` becomes true counts as a visit and reads the choices again.
 * Keep `api` stable between renders: a new one means a new session and starts over.
 */
export function usePreferences(
  api: PreferencesApi,
  explain: (error: unknown) => string,
  visible = true,
) {
  const [held, setHeld] = useState<HeldSettings>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  // Each load gets a new number. Answers that carry an old number are dropped.
  const visit = useRef(0);
  // State changes only on the next draw, so a ref is what stops a fast second press.
  const locked = useRef(false);
  // Whether this visit still needs a load. A visit during a save waits for the save to end.
  const loadDue = useRef(true);

  // Choices of an earlier session are never shown or saved.
  const settings = held?.api === api ? held : undefined;

  /** Read the saved choices again. A form that is already open stays, but locked. */
  async function load() {
    const current = ++visit.current;

    locked.current = true;
    setLoading(true);
    if (!settings) setMessage('');

    try {
      const fresh = await loadSettings(api);
      const { preferences, circles } = fresh;
      if (current !== visit.current) return;

      const draft = settings
        ? keepChanges(settings.stored, settings.preferences, preferences)
        : preferences;
      // A lock that arrived while the form was open overrides unsaved channel-off drafts.
      const safeDraft = fresh.lockedByParent
        ? { ...draft, email: true, push: true }
        : draft;

      setHeld({
        api,
        circles,
        lockedByParent: fresh.lockedByParent,
        stored: preferences,
        preferences: safeDraft,
      });
    } catch (error) {
      if (current !== visit.current) return;

      if (settings && hasChanges(settings.stored, settings.preferences)) {
        setMessage(`Your settings could not be read again. Your unsaved changes are still here. ${explain(error)}`);
        return;
      }

      // Nothing to lose here, and saving old choices could undo a change made on another device.
      setHeld(undefined);
      setMessage(`Your settings did not load, so they cannot be changed. ${explain(error)}`);
    } finally {
      if (current === visit.current) {
        locked.current = false;
        setLoading(false);
      }
    }
  }

  // A new session or a closed screen drops every running answer.
  useEffect(() => () => {
    visit.current++;
    locked.current = false;
    loadDue.current = true;
    setSaving(false);
  }, [api]);

  // Leaving clears the old message. A save that ends later can still leave its own.
  useEffect(() => {
    if (visible) return;

    loadDue.current = true;
    setMessage('');
  }, [visible]);

  useEffect(() => {
    if (!visible || saving || !loadDue.current) return;

    loadDue.current = false;
    void load();
  }, [api, visible, saving]);

  /** Put changed choices on the screen. Nothing is sent until save. */
  function change(preferences: NotificationPreferences) {
    if (!settings || locked.current) return;

    setHeld({ ...settings, preferences });
    setMessage('');
  }

  /** Send the complete choices, then show what the server stored. */
  async function save() {
    if (!settings || locked.current) return;

    const current = visit.current;

    locked.current = true;
    setSaving(true);
    setMessage('');

    try {
      const response = await api.save(settings.preferences);
      const preferences = checkPreferences(response);
      const lockedByParent = Boolean(
        response && typeof response === 'object' &&
        (response as { lockedByParent?: unknown }).lockedByParent === true,
      );
      if (current !== visit.current) return;

      setHeld({ ...settings, stored: preferences, preferences, lockedByParent });
      setMessage('Settings saved.');
    } catch (error) {
      if (current === visit.current) {
        const failure = error as { status?: number; code?: string };
        const lockedByParent = failure.code === 'PARENT_NOTIFICATION_LOCKED';
        if (lockedByParent) {
          setHeld({
            ...settings,
            stored: { ...settings.stored, email: true, push: true },
            preferences: { ...settings.preferences, email: true, push: true },
            lockedByParent: true,
          });
        }
        setMessage(`Your changes were not confirmed. ${lockedByParent
          ? 'Locked by your parent. Email and push preferences must stay on.'
          : explain(error)}`);
      }
    } finally {
      if (current === visit.current) {
        locked.current = false;
        setSaving(false);
      }
    }
  }

  return {
    settings,
    busy: loading || saving,
    saving,
    message,
    unlisted: settings ? unlistedMutedText(settings) : '',
    load,
    save,

    /** Turn email or browser and phone notices on or off. */
    setChannel(channel: 'email' | 'push', on: boolean) {
      if (settings && !(settings.lockedByParent && !on)) {
        change({ ...settings.preferences, [channel]: on });
      }
    },

    /** Mute or unmute one listed circle. */
    setCircleMuted(circleId: string, muted: boolean) {
      if (settings) change(setMuted(settings.preferences, circleId, muted));
    },
  };
}
