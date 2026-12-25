import React, { useEffect, useState } from 'react';
import type { MemberProfile as Profile, MemberSession } from '../../../packages/member-ui/session';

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
  </article>;
}
