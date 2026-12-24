import React from 'react';
import { createRoot } from 'react-dom/client';
import { Groups } from '../../packages/groups-ui/Groups';

// Plain controls so the browser test can use the shared Groups screen in demo mode.
createRoot(document.getElementById('root')!).render(
  <Groups
    origin=""
    MapView={() => null}
    Line={({ text }) => <p>{text}</p>}
    Field={({ label, value, change }) =>
      <label>{label}<input value={value} onChange={event => change(event.target.value)} /></label>}
    Button={({ label, press, disabled }) => <button disabled={disabled} onClick={press}>{label}</button>}
  />,
);
