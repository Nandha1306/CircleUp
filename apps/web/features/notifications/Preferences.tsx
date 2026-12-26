import { useState } from 'react';
import { api, feedback } from '../../../../packages/browser/api';

type Group = { id: string; name: string };

import { startBrowserPush, stopBrowserPush } from './browserPush';

/** Form that replaces the member's email, push and muted-circle settings, and registers this browser. */
export function Preferences() {
  const [groups, setGroups] = useState<Group[]>();
  const [confirmed, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  /** Run one save action, showing its result or error and blocking other buttons meanwhile. */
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
    <h2>Delivery preferences</h2>
    <p>
      Saving replaces your email, push and muted circle settings. Current settings cannot be retrieved.
      Unchecked circles will be unmuted.
    </p>
    {!groups ? <button
      disabled={busy}
      onClick={() =>
        run(async () => {
          const page = await api<{ items: Group[]; nextCursor?: string }>('/groups');

          if (page.nextCursor) {
            return 'Some circles are missing. Saving is disabled to protect your mute list.';
          }

          setGroups(page.items);

          return '';
        })
      }
    >
      Set preferences
    </button> : <form
      onChange={() => setMessage('')}
      onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);

        confirm(false);

        void run(async () => {
          await api('/notifications/preferences', 'PUT', {
            email: data.get('email') === 'on',
            push: data.get('push') === 'on',
            mutedGroupIds: data.getAll('muted'),
          });

          return 'Preferences saved. Delivery depends on provider availability.';
        });
      }}
    >
      <fieldset disabled={busy}>
        {['Email', 'Push'].map(channel => <label key={channel}>
          {channel}
          <select required name={channel.toLowerCase()} defaultValue="">
            <option value="" disabled>
              Choose
            </option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </label>)}
        <h3>Mute circles</h3>
        {!groups.length && <p>No circles available.</p>}
        {groups.map(group => <label key={group.id}>
          <input type="checkbox" name="muted" value={group.id} />
          {group.name}
        </label>)}
        <label>
          <input
            checked={confirmed}
            onChange={event => confirm(event.target.checked)}
            required
            type="checkbox"
          />
          Replace all previous settings
        </label>
        <button>Save preferences</button>
      </fieldset>
    </form>}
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
