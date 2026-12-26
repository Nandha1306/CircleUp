import React, { useEffect, useMemo, useState } from 'react';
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
  const [profile, setProfile] = useState<Profile>();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);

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
    setBusy(true);
    setMessage('');

    try {
      const value = await session.profile(name);
      setProfile(value);
      setName(value.displayName);
      setMessage('Profile saved.');
    } catch {
      setMessage('Could not save your profile. Please try again.');
    } finally {
      setBusy(false);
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

  return <article>
    <h2>Your profile</h2>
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
    <section>
      <h3>Your data</h3>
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
    </section>
  </article>;
}
