import { Park } from './Park';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Groups } from '../../packages/groups-ui/Groups';
import './groups.css';
import { onSessionEnd } from '../../packages/browser/api';
import { Shell } from '../../packages/browser/Shell';
import { Inbox } from './features/notifications/Inbox';
import { takeInvite } from '../../packages/browser/Workspace';
import { MemberAlbums } from './features/MemberAlbums';
import AlbumDemo from './AlbumDemo';
import { RealtimeMemberApp } from './RealtimeMemberApp';

// Preserve the owner's account switcher, local transport, controls and Park renderer.
/** The local demo Groups screen with plain browser controls. */
function GroupDemo({ token }: { token: string }) {
  return <>
    <p>Local Groups demo · Uses its own synthetic accounts.</p>
    <Groups
      MapView={Park}
      initial={token}
      origin="http://127.0.0.1:8102"
      webOrigin={location.origin}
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
  </>;
}

/** The web app used with the mock API: sign-in shell with inbox, albums and demo groups. */
function MemberApp() {
  const [token, setToken] = useState(() =>
    takeInvite(new URL(location.href), () => history.replaceState(null, '', '/')),
  );

  // Drop the fragment on logout or expiration before the next account signs in.
  useEffect(() => onSessionEnd(() => setToken('')), []);

  return <Shell
    initial={token ? 'Groups' : 'Inbox'}
    pages={{
      Inbox: <Inbox />,
      Albums: <MemberAlbums />,
      ...(import.meta.env.DEV && { Groups: <GroupDemo token={token} /> }),
    }}
  />;
}

createRoot(document.getElementById('root')!).render(
  (import.meta.env.MODE === 'member' || import.meta.env.MODE === 'gateway' || import.meta.env.PROD) 
    ? <RealtimeMemberApp />
    : import.meta.env.DEV && import.meta.env.MODE === 'album' ? <div className="media-albums">
    <AlbumDemo />
  </div> : <MemberApp />,
);
