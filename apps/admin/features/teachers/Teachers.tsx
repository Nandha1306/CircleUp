import { useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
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
  const [formOpen, setFormOpen] = useState(false);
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
      if (teacher) {
        setEmail('');
        setFormOpen(false);
      }
      setMessage(teacher ? 'Teacher access granted.' : 'Teacher access removed.');
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-teachers">
    <h2>Teachers</h2>
    <div className="admin-tools">
      <button type="button" className="admin-outline" disabled={busy} onClick={() => void load()}>Refresh teachers</button>
      <button type="button" disabled={busy} onClick={() => { setEmail(''); setFormOpen(true); }}>Add teacher</button>
    </div>
    {formOpen && <Dialog title="Add a teacher" onClose={() => setFormOpen(false)}><form className="admin-catalog-form"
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
      <p className="admin-region-policy">Granting teacher access uses the signed-in account email. School verification remains part of the existing Identity flow.</p>
      <div><button disabled={busy || !email.trim()}>Save teacher</button><button type="button" className="admin-outline" disabled={busy} onClick={() => setFormOpen(false)}>Cancel</button></div>
    </form></Dialog>}
    <p role="status">{busy ? 'Loading…' : message}</p>
    {teachers.length > 0 && <article><table>
      <thead><tr><th>Teacher</th><th>School email</th><th>Access</th></tr></thead>
      <tbody>{teachers.map(teacher => <tr key={teacher.id}>
        <th scope="row">{teacher.displayName}</th><td>{teacher.email}</td>
        <td><button type="button" className="admin-danger" disabled={busy} onClick={() => setConfirming(teacher.id)}>Remove</button></td>
      </tr>)}</tbody>
    </table></article>}
    {confirming && teachers.find(teacher => teacher.id === confirming) && <Dialog title="Remove teacher access?" onClose={() => setConfirming(undefined)}>
      <p>{teachers.find(teacher => teacher.id === confirming)?.displayName} will no longer have teacher access.</p>
      <div className="admin-dialog-actions">
        <button type="button" className="admin-danger" disabled={busy} onClick={() => void update(teachers.find(teacher => teacher.id === confirming)!.email, false)}>Remove teacher</button>
        <button type="button" className="admin-outline" disabled={busy} onClick={() => setConfirming(undefined)}>Cancel</button>
      </div>
    </Dialog>}
  </section>;
}
