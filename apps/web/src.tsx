import { Park } from './Park';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Groups } from '../../packages/groups-ui/Groups';
import './groups.css';
import { Workspace, takeInvite } from '../../packages/browser/Workspace';

const token = takeInvite(new URL(location.href), () => history.replaceState(null, '', '/'));

// Preserve the owner's account switcher, local transport, controls and Park renderer.
const demo = import.meta.env.DEV ? (
      <Groups
        MapView={Park}
        initial={token}
        origin="http://127.0.0.1:8102"
        Line={({ text }) => <p aria-live="polite">{text}</p>}
        Field={({ label, value, change }) => (
          <label>
            {label}
            <input value={value} onChange={(e) => change(e.target.value)} />
          </label>
        )}
        Button={({ label, press, disabled }) => (
          <button disabled={disabled} onClick={press}>
            {label}
          </button>
        )}
      />
) : null;

createRoot(document.getElementById('root')!).render(
  <main className="cu-shell">
    <header><strong>CircleUp</strong> / Members</header>
    <Workspace initial={token ? 'Groups' : 'Overview'} pages={{
      Overview: <p>Welcome to CircleUp.</p>,
      ...(demo && { Groups: demo }),
    }}/>
  </main>,
);
