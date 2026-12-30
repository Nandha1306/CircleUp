import { useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { useFirstVisit } from '../useFirstVisit';

/** One teacher returned by the admin teacher endpoint. */
type Teacher = {
  id: string;
  email: string;
  displayName: string;
};

/** Pick a readable error message for teacher management requests. */
function teacherFeedback(error: unknown): string {
  if (error instanceof HttpError) {
    if (error.status === 404) return 'No CircleUp account uses this email.';
    if (error.status === 409) return 'A teacher must be 18 or older.';
  }

  return feedback(error);
}

/** Admin screen to view teachers, grant teacher access by email and remove it. */
export function Teachers() {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [email, setEmail] = useState('');
  const [confirming, setConfirming] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useFirstVisit(() => void load());

  /** Clear the displayed list when admin authorization fails. */
  function handleError(error: unknown) {
    if (error instanceof HttpError && [401, 403].includes(error.status)) {
      setTeachers([]);
      setConfirming(undefined);
    }

    setMessage(teacherFeedback(error));
  }

  /** Fetch the current list of teachers from Identity. */
  async function load() {
    setBusy(true);
    setMessage('');

    try {
      const page = await api<{ items: Teacher[] }>('/admin/teachers');
      setTeachers(page.items);
      setConfirming(undefined);
      setMessage(page.items.length ? '' : 'No teachers yet.');
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  }

  /** Grant or remove teacher status, then reload the list. */
  async function update(targetEmail: string, teacher: boolean) {
    const trimmed = targetEmail.trim();
    if (!trimmed) return;

    setBusy(true);
    setMessage('');

    try {
      await api('/admin/teachers', 'PUT', { email: trimmed, teacher });
      const page = await api<{ items: Teacher[] }>('/admin/teachers');
      setTeachers(page.items);
      setConfirming(undefined);
      if (teacher) setEmail('');
      setMessage(teacher ? 'Teacher access granted.' : 'Teacher access removed.');
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button disabled={busy} onClick={() => void load()}>
      Refresh teachers
    </button>
    <form
      onSubmit={e => {
        e.preventDefault();
        void update(email, true);
      }}
    >
      <label>
        Account email
        <input
          type="email"
          required
          maxLength={254}
          disabled={busy}
          value={email}
          onChange={e => setEmail(e.target.value)}
        />
      </label>
      <button disabled={busy || !email.trim()}>Make teacher</button>
    </form>
    <p role="status">{busy ? 'Loading…' : message}</p>
    {teachers.map(teacher => <article key={teacher.id}>
      <strong>{teacher.displayName}</strong>
      <p>{teacher.email}</p>
      {confirming === teacher.id
        ? <>
            <button disabled={busy} onClick={() => void update(teacher.email, false)}>
              Confirm remove teacher
            </button>
            <button disabled={busy} onClick={() => setConfirming(undefined)}>
              Cancel
            </button>
          </>
        : <button disabled={busy} onClick={() => setConfirming(teacher.id)}>
            Remove teacher
          </button>}
    </article>)}
  </>;
}
