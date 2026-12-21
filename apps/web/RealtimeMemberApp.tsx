import { Park } from './Park';
import React, { useState } from 'react';
import { Groups } from '../../packages/groups-ui/Groups';
import './groups.css';
import { Workspace, takeInvite } from '../../packages/browser/Workspace';
import { MemberSignIn, type SignInControls } from '../../packages/member-ui/SignIn';

const controls: SignInControls = {
  Line: ({ text }) => <p aria-live="polite">{text}</p>,
  Field: ({ label, value, change }) => <label>{label}<input value={value} onChange={event => change(event.target.value)} /></label>,
  Button: ({ label, press, disabled }) => <button disabled={disabled} onClick={press}>{label}</button>,
};
export function RealtimeMemberApp() {
  const [token, setToken] = useState(() => takeInvite(new URL(location.href), () => history.replaceState(null, '', '/')));
  const member = <MemberSignIn {...controls} ended={() => setToken('')} platform="web" origin={import.meta.env.VITE_IDENTITY_ORIGIN ?? 'https://localhost:8101'}>
    {session => <Groups {...controls} MapView={Park} initial={token} session={session}
      origin={import.meta.env.VITE_GROUPS_ORIGIN ?? 'https://localhost:8102'}
      locationOrigin={import.meta.env.VITE_LOCATION_ORIGIN ?? 'https://localhost:8105'}
      feed={{ platform: 'web', origin: import.meta.env.VITE_REALTIME_ORIGIN ?? 'https://localhost:8104',
        socketUrl: import.meta.env.VITE_REALTIME_SOCKET ?? 'wss://localhost:8104/v1/realtime/socket' }} />}
  </MemberSignIn>;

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

  return (
    <main className="cu-shell">
      <header><strong>CircleUp</strong> / Members</header>
      <Workspace initial={token ? 'Groups' : 'Overview'} pages={{
        Overview: <p>Welcome to CircleUp.</p>,
        Groups: import.meta.env.MODE === 'member' || !import.meta.env.DEV ? member : demo,
      }}/>
    </main>
  );
}
