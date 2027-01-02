import { useContext, useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { WorkspacePageVisible } from '../../../../packages/browser/Workspace';
import {
  settingsText,
  type PreferenceCircle,
  type PreferencesApi,
} from '../../../../packages/notifications/preferences';
import { usePreferences } from '../../../../packages/notifications/usePreferences';
import { startBrowserPush, stopBrowserPush } from './browserPush';

// Outside the component, so the hook sees the same object on every draw.
const preferencesApi: PreferencesApi = {
  read: () => api('/notifications/preferences'),
  save: preferences => api('/notifications/preferences', 'PUT', preferences),
  circles: cursor =>
    api<{ items: PreferenceCircle[]; nextCursor?: string }>(
      '/groups' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    ),
};

/** Form for the member's email, browser notice and muted-circle settings, plus this browser's own switch. */
export function Preferences() {
  const visible = useContext(WorkspacePageVisible);
  const form = usePreferences(preferencesApi, error =>
    error instanceof HttpError && error.code === 'PARENT_NOTIFICATION_LOCKED'
      ? 'Locked by your parent. Email and push preferences must stay on.'
      : feedback(error), visible);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  /** Run one browser action, showing its result or error and blocking the other button meanwhile. */
  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage('');

    try {
      setMessage(await action());
    } catch (error) {
      setMessage(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  return <article>
    <h2>Notification settings</h2>
    {form.settings?.lockedByParent && <p role="status">
      Locked by your parent. Email and push preferences stay on; device permission and delivery still depend on each service.
    </p>}
    {form.settings && <form
      onSubmit={event => {
        event.preventDefault();
        void form.save();
      }}
    >
      <fieldset disabled={form.busy}>
        {([['email', 'Email'], ['push', 'Browser and phone notices']] as const).map(([channel, label]) => <div
          key={channel}
        >
          <label>
            {label}
            <select
              name={channel}
              disabled={form.settings?.lockedByParent}
              value={form.settings!.preferences[channel] ? 'on' : 'off'}
              onChange={event => form.setChannel(channel, event.target.value === 'on')}
            >
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
          <p>{settingsText[channel]}</p>
        </div>)}
        <h3>Mute circles</h3>
        <p>{settingsText.mute}</p>
        {!form.settings.circles.length && <p>No circles available.</p>}
        {form.settings.circles.map(circle => <label key={circle.id}>
          <input
            type="checkbox"
            name="muted"
            checked={form.settings!.preferences.mutedGroupIds.includes(circle.id)}
            onChange={event => form.setCircleMuted(circle.id, event.target.checked)}
          />
          {circle.name}
        </label>)}
        {form.unlisted && <p>{form.unlisted}</p>}
        <button>Save settings</button>
      </fieldset>
    </form>}
    <p role="status">
      {form.saving ? 'Saving…' : form.busy ? 'Loading your settings…' : form.message}
    </p>
    {!form.settings && !form.busy && <button onClick={() => void form.load()}>Try again</button>}
    <p role="status">{message}</p>
    <button
      disabled={busy}
      onClick={() =>
        run(async () => {
          try {
            return await startBrowserPush();
          } catch (error) {
            // Browsers name their own failures; HTTP failures keep the usual text.
            if (error instanceof DOMException) return 'This browser refused notifications here.';
            throw error;
          }
        })
      }
    >
      Turn on notifications in this browser
    </button>
    <button
      disabled={busy}
      onClick={() =>
        run(async () => {
          await stopBrowserPush();
          return 'Notifications are off in this browser.';
        })
      }
    >
      Turn off
    </button>
  </article>;
}
