import { Park } from './Park';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Groups } from '../../packages/groups-ui/Groups';
import './groups.css';
const token = location.hash.slice(1);
if (token && location.pathname === '/join') history.replaceState(null, '', '/');
createRoot(document.getElementById('root')!).render(
  <main>
    <h1>CircleUp</h1>
    {import.meta.env.DEV ? (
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
    ) : (
      <p>Stage A · Member web workspace</p>
    )}
  </main>,
);
