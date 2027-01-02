import { useMemo, useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
import { useFirstVisit } from '../useFirstVisit';

type User = { id: string; displayName: string; status: 'active' | 'suspended' };
type Page = { items: User[]; nextCursor?: string };
type Action = 'suspend' | 'reinstate';
type Confirmation = { userId: string; action: Action; reason: string; key: string; submitted: boolean };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validUser(value: unknown): value is User {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const user = value as Record<string, unknown>;
  return typeof user.id === 'string' && uuid.test(user.id) &&
    typeof user.displayName === 'string' && typeof user.status === 'string' &&
    ['active', 'suspended'].includes(user.status);
}

function validPage(value: unknown): value is Page {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every(validUser) &&
    (page.nextCursor === undefined || (typeof page.nextCursor === 'string' && page.nextCursor.length > 0));
}

export function Users() {
  const [users, setUsers] = useState<User[]>();
  const [cursor, setCursor] = useState<string>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | User['status']>('all');
  const [pending, setPending] = useState<Confirmation>();
  const [detailId, setDetailId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useFirstVisit(() => void load());

  function clearProtected(text: string) {
    setUsers(undefined);
    setCursor(undefined);
    setPending(undefined);
    setDetailId(undefined);
    setSearch('');
    setStatus('all');
    setMessage(text);
  }

  function authDenied(error: unknown) {
    return error instanceof HttpError && [401, 403].includes(error.status);
  }

  async function load(after?: string) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setPending(undefined);
    setDetailId(undefined);
    try {
      const query = new URLSearchParams({ limit: '25' });
      if (after) query.set('cursor', after);
      const result: unknown = await api('/admin/users?' + query.toString());
      if (!validPage(result)) throw new Error('Invalid users response');
      setUsers(previous => {
        const byId = new Map((after ? previous ?? [] : []).map(user => [user.id, user]));
        for (const user of result.items) byId.set(user.id, user);
        return [...byId.values()];
      });
      setCursor(result.nextCursor);
      setMessage('Loaded ' + result.items.length + ' users on this page.');
    } catch (error) {
      if (authDenied(error)) {
        clearProtected('Access was denied. Protected user data was cleared.');
      } else if (!after) {
        clearProtected(feedback(error) + ' User data was cleared.');
      } else {
        setMessage(feedback(error));
      }
    } finally {
      setBusy(false);
    }
  }

  function begin(user: User) {
    setDetailId(undefined);
    setMessage('');
    setPending({
      userId: user.id,
      action: user.status === 'active' ? 'suspend' : 'reinstate',
      reason: '',
      key: crypto.randomUUID(),
      submitted: false,
    });
  }

  async function confirm() {
    if (!pending || busy) return;
    const target = users?.find(user => user.id === pending.userId);
    const expectedAction = target?.status === 'active' ? 'suspend' : target?.status === 'suspended' ? 'reinstate' : undefined;
    const reason = pending.reason.trim();
    if (!target || expectedAction !== pending.action || reason.length < 1 || reason.length > 1000) {
      setPending(undefined);
      setMessage('The selected user changed. Select the user and action again.');
      return;
    }

    setBusy(true);
    setMessage('');
    setPending({ ...pending, submitted: true });
    try {
      const result: unknown = await api(
        `/admin/users/${encodeURIComponent(pending.userId)}/moderation`,
        'POST',
        { action: pending.action, reason },
        pending.key,
      );
      const expectedStatus = pending.action === 'suspend' ? 'suspended' : 'active';
      if (!validUser(result) || result.id !== pending.userId || result.status !== expectedStatus) {
        throw new Error('The server returned an unexpected moderation result.');
      }
      setUsers(previous => previous?.map(user => user.id === result.id ? result : user));
      setPending(undefined);
      setMessage(pending.action === 'suspend' ? 'User suspended.' : 'User reinstated.');
    } catch (error) {
      if (authDenied(error) || (error instanceof HttpError && error.status === 404)) {
        clearProtected('Access was denied. Protected user data was cleared.');
      } else if (error instanceof HttpError && [400, 409].includes(error.status)) {
        clearProtected('The change was rejected. Reload users and review the current status.');
      } else {
        setPending({ ...pending, reason, submitted: true });
        setMessage(feedback(error) + ' Retry the same action or cancel it.');
      }
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setPending(undefined);
    setMessage('Moderation cancelled.');
  }

  const visible = useMemo(() => (users ?? []).filter(user =>
    (status === 'all' || user.status === status) &&
    user.displayName.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [users, search, status]);
  const target = pending && users?.find(user => user.id === pending.userId);
  const detail = users?.find(user => user.id === detailId);
  const actionName = pending?.action === 'suspend' ? 'suspension' : 'reinstatement';

  return <section className="admin-users">
    <div className="admin-tools">
      {users && <>
        <label className="admin-find">Find a user
          <input type="search" value={search} disabled={busy} onChange={event => setSearch(event.currentTarget.value)} />
        </label>
        <label className="admin-find">Status
          <select value={status} disabled={busy} onChange={event => setStatus(event.currentTarget.value as typeof status)}>
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
        </label>
      </>}
      <button type="button" className="admin-soft" disabled={busy || !!pending} onClick={() => void load()}>
        {users ? 'Reload users' : 'Load users'}
      </button>
    </div>
    <p role="status" aria-live="polite">{busy ? 'Working…' : message || (users ? `${visible.length} users shown from loaded pages.` : 'User data has not been loaded.')}</p>
    {users && <>
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">User ID</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
        <tbody>{visible.map(user => <tr key={user.id}>
          <th scope="row">{user.displayName}</th>
          <td><code>{user.id}</code></td>
          <td><span className={'admin-pill admin-pill-' + user.status}>{user.status}</span></td>
          <td><button type="button" className="admin-outline" disabled={busy || !!pending} onClick={() => setDetailId(user.id)}>Open</button></td>
        </tr>)}</tbody>
      </table>
      {visible.length === 0 && <p>No users match the loaded-page search and status filter.</p>}
      {cursor && <button type="button" className="admin-soft" disabled={busy || !!pending} onClick={() => void load(cursor)}>More users</button>}
    </>}
    {detail && <Dialog title="User details" onClose={() => setDetailId(undefined)}>
      <article className="admin-user-details">
        <h3>{detail.displayName}</h3>
        <dl>
          <div><dt>User ID</dt><dd><code>{detail.id}</code></dd></div>
          <div><dt>Status</dt><dd><span className={'admin-pill admin-pill-' + detail.status}>{detail.status}</span></dd></div>
        </dl>
        <p>Circle memberships and report context are not included in the users response. Open Groups or Reports to review those records.</p>
        <div className="admin-dialog-actions">
          <button type="button" disabled={busy || !!pending} onClick={() => begin(detail)}>{detail.status === 'active' ? 'Suspend account' : 'Restore account'}</button>
          <button type="button" className="admin-outline" onClick={() => setDetailId(undefined)}>Close</button>
        </div>
      </article>
    </Dialog>}
    {pending && target && <Dialog title={`Confirm ${actionName}`} onClose={cancel}><form className="admin-users__confirm" onSubmit={event => {
      event.preventDefault();
      void confirm();
    }}>
      <p>{pending.action === 'suspend'
        ? 'All sessions will end. Sign-in will be blocked until reinstatement.'
        : 'A fresh sign-in will be required. Old sessions stay revoked.'}</p>
      <p>{pending.action === 'suspend' ? 'Suspend' : 'Reinstate'} {target.displayName} ({target.id})?</p>
      <label>Reason for {actionName}
        <textarea autoFocus required minLength={1} maxLength={1000} rows={4} disabled={busy || pending.submitted}
          value={pending.reason} onChange={event => setPending({ ...pending, reason: event.currentTarget.value })} />
      </label>
      <div className="admin-users__confirm-actions">
        <button type="submit" disabled={busy || pending.reason.trim().length < 1 || pending.reason.trim().length > 1000}>
          {pending.submitted ? `Retry ${actionName}` : `Confirm ${actionName}`}
        </button>
        <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </form></Dialog>}
  </section>;
}
