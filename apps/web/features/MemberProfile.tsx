import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDeletionApi,
  DeleteAccount,
  fetchOwnedCircles,
} from '../../../packages/member-ui/deletion';
import {
  ExportData,
  type ExportOrigins,
  type MemberDataExport,
} from '../../../packages/member-ui/export';
import { legalSummary } from '../../../packages/member-ui/legal-summary';
import { BlockedPeople } from '../../../packages/member-ui/BlockedPeople';
import { WorkspaceNavigation } from '../../../packages/browser/Workspace';
import type { MemberProfile as Profile, MemberSession } from '../../../packages/member-ui/session';

/** The eight service origins for the web member app, falling back to same-origin proxy paths. */
const exportOrigins: ExportOrigins = {
  identity: import.meta.env.VITE_IDENTITY_ORIGIN ?? '',
  groups: import.meta.env.VITE_GROUPS_ORIGIN ?? '',
  location: import.meta.env.VITE_LOCATION_ORIGIN ?? '',
  media: '',
  notifications: '',
  expenses: import.meta.env.VITE_EXPENSES_ORIGIN ?? '',
  calls: import.meta.env.VITE_CALLS_ORIGIN ?? '',
  events: '',
};

/** Save the exported JSON as a browser download and release the temporary object URL. */
async function saveExportFile(data: MemberDataExport, fileName: string, signal: AbortSignal) {
  if (signal.aborted) return;

  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  try {
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Some browsers read the file just after the click, so release it a little later.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** One line of text in the download section, announced when it changes. */
const ExportLine = ({ text }: { text: string }) => <p role="status">{text}</p>;

/** The download button; defined here so typing a name above never replaces a focused button. */
const ExportButton = ({
  label,
  disabled,
  press,
}: {
  label: string;
  disabled: boolean;
  press: () => void;
}) => (
  <button type="button" disabled={disabled} onClick={press}>
    {label}
  </button>
);

/** The text field for the emailed deletion code. */
const DeletionField = ({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change(value: string): void;
}) => (
  <label>
    {label}
    <input value={value} inputMode="numeric" onChange={event => change(event.target.value)} />
  </label>
);

/** The member's profile page, where only the display name can be changed. */
export function MemberProfile({ session }: { session: MemberSession }) {
  const navigate = useContext(WorkspaceNavigation);
  const [page, setPage] = useState<'Profile' | 'Blocked' | 'My data' | 'Delete account' | 'Terms'>('Profile');
  const [profile, setProfile] = useState<Profile>();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const saving = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => saving.current?.abort(), [session]);

  useEffect(() => {
    const controller = new AbortController();
    setMessage('');

    void session
      .profile(undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setProfile(value);
        setName(value.displayName);
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('Profile unavailable. Please try again.');
      });

    return () => controller.abort();
  }, [session, attempt]);

  /** Save the new display name. */
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    const controller = new AbortController();
    saving.current = controller;
    setBusy(true);
    setMessage('');

    try {
      const value = await session.profile(name, controller.signal);
      if (controller.signal.aborted) return;
      setProfile(value);
      setName(value.displayName);
      setMessage('Profile saved.');
    } catch {
      if (!controller.signal.aborted) setMessage('Could not save your profile. Please try again.');
    } finally {
      if (saving.current === controller) saving.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const epoch = session.sessionEpoch;

  const deletionApi = useMemo(
    () =>
      createDeletionApi({
        origin: exportOrigins.identity,
        platform: 'web',
        email: session.identity?.email ?? '',
        access: signal => session.access(signal),
        current: () => session.sessionEpoch === epoch && Boolean(session.identity),
      }),
    [session, epoch],
  );

  return <div className="account-page">
    <nav className="account-tabs" aria-label="Account sections">
      {(['Profile', 'Blocked', 'My data', 'Delete account', 'Terms'] as const).map(name => <button key={name} type="button" aria-pressed={page === name} onClick={() => setPage(name)}>{name}</button>)}
    </nav>
    <div className="account-columns"><article hidden={page !== 'Profile'}>
    <h2>Profile</h2>
    {profile ? <form onSubmit={save}>
      <p>{profile.email}</p>
      <p>Region: {profile.region}</p>
      <label>
        Display name
        <input
          value={name}
          maxLength={80}
          disabled={busy}
          onChange={event => setName(event.target.value)}
          required
        />
      </label>
      <p>Your date of birth is locked after registration.</p>
      <button disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save profile'}</button>
    </form> : <>
      {!message && <p role="status">Loading profile…</p>}
      {message && <button onClick={() => retry(value => value + 1)}>Retry profile</button>}
    </>}
    <p role="status">{message}</p>
    <div className="account-actions">
      <button type="button" onClick={() => navigate?.('Inbox')}>Notification settings</button>
      <button type="button" onClick={() => setPage('Terms')}>Terms and privacy</button>
      <button type="button" onClick={() => setPage('Blocked')}>Blocked people</button>
      <button type="button" onClick={() => setPage('My data')}>Download my data</button>
      <button type="button" onClick={() => setPage('Delete account')}>Delete account</button>
    </div>
    </article>
    {page === 'Terms' && <article><h2>Terms and privacy</h2>{legalSummary.map(section => <section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)}</article>}
    {page === 'Blocked' && <article><h2>Blocked people</h2>
      <BlockedPeople session={session} origin={exportOrigins.groups} Line={ExportLine} Button={ExportButton} />
    </article>}
    <article hidden={page !== 'My data'}>
      <h2>Download my data</h2>
      <p>Your own profile, circles, expenses and messages in one download.</p>
      <ExportData
        platform="web"
        origins={exportOrigins}
        sessionKey={epoch}
        access={signal => session.access(signal)}
        current={() => session.sessionEpoch === epoch && Boolean(session.identity)}
        save={saveExportFile}
        Line={ExportLine}
        Button={ExportButton}
      />
    </article>
    <article hidden={page !== 'Delete account'}>
      <h2>Delete account</h2>
      <DeleteAccount
        api={deletionApi}
        sessionKey={epoch}
        ownedCircles={() =>
          fetchOwnedCircles(exportOrigins.groups, session.identity?.userId ?? '', () =>
            session.access(),
          )
        }
        signedOut={notice => session.endWithNotice(notice)}
        current={() => session.sessionEpoch === epoch && Boolean(session.identity)}
        Line={ExportLine}
        Button={ExportButton}
        Field={DeletionField}
      />
    </article>
    <aside className="account-privacy"><h3>Your privacy</h3>
      <p><strong>You choose when to share</strong><br />Location sharing starts when you turn it on.</p>
      <p><strong>Your data is yours</strong><br />Download your data any time.</p>
      <p><strong>Report or block</strong><br />Manage people in your circle’s Members section.</p>
    </aside>
    </div>
  </div>;
}
