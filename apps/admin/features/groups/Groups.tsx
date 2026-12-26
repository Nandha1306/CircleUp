import { useMemo, useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import './groups.css';

type Group = {
  id: string;
  name: string;
  currency: string;
  status: 'forming' | 'active' | 'disabled';
  ownerId: string;
  memberCount: number;
};

type Page = { items: Group[]; nextCursor?: string };
type Action = 'disable' | 'restore';
type Confirmation = {
  groupId: string;
  groupName: string;
  action: Action;
  reason: string;
  key: string;
  submitted: boolean;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validGroup(value: unknown): value is Group {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const group = value as Record<string, unknown>;
  return (
    typeof group.id === 'string' &&
    uuid.test(group.id) &&
    typeof group.name === 'string' &&
    typeof group.currency === 'string' &&
    typeof group.status === 'string' &&
    ['forming', 'active', 'disabled'].includes(group.status) &&
    typeof group.ownerId === 'string' &&
    uuid.test(group.ownerId) &&
    typeof group.memberCount === 'number'
  );
}

function validPage(value: unknown): value is Page {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const page = value as Record<string, unknown>;
  return (
    Array.isArray(page.items) &&
    page.items.every(validGroup) &&
    (page.nextCursor === undefined ||
      (typeof page.nextCursor === 'string' && page.nextCursor.length > 0))
  );
}

export function Groups() {
  const [groups, setGroups] = useState<Group[]>();
  const [cursor, setCursor] = useState<string>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | Group['status']>('all');
  const [pending, setPending] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  function clearProtected(text: string) {
    setGroups(undefined);
    setCursor(undefined);
    setPending(undefined);
    setSearch('');
    setStatus('all');
    setMessage(text);
  }

  function authDenied(error: unknown) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      clearProtected('Admin sign-in or groups moderation permission is required.');
      return true;
    }
    return false;
  }

  async function load(after?: string) {
    setBusy(true);
    setMessage('');
    try {
      const path = '/admin/groups' + (after ? '?cursor=' + encodeURIComponent(after) : '');
      const raw = await api<unknown>(path);
      if (!validPage(raw)) {
        clearProtected('Unexpected response from /admin/groups.');
        return;
      }
      setGroups(prev => (after && prev ? [...prev, ...raw.items] : raw.items));
      setCursor(raw.nextCursor);
    } catch (error) {
      if (!authDenied(error)) {
        setMessage(feedback(error));
      }
    } finally {
      setBusy(false);
    }
  }

  function openConfirmation(group: Group, action: Action) {
    setMessage('');
    setPending({
      groupId: group.id,
      groupName: group.name,
      action,
      reason: '',
      key: crypto.randomUUID(),
      submitted: false,
    });
  }

  async function submitModeration() {
    if (!pending) return;
    const reason = pending.reason.trim();
    if (!reason) {
      setPending({ ...pending, submitted: true });
      return;
    }

    setBusy(true);
    setMessage('');
    try {
      const updated = await api<unknown>(
        `/admin/groups/${encodeURIComponent(pending.groupId)}/moderation`,
        'POST',
        { action: pending.action, reason },
        pending.key,
      );
      if (!validGroup(updated)) {
        setMessage('Unexpected response from moderation endpoint.');
        return;
      }
      setGroups(prev => prev?.map(g => (g.id === updated.id ? updated : g)));
      setPending(undefined);
      setMessage(`Group "${updated.name}" is now ${updated.status}.`);
    } catch (error) {
      if (!authDenied(error)) {
        setMessage(feedback(error));
      }
    } finally {
      setBusy(false);
    }
  }

  const visible = useMemo(() => {
    if (!groups) return [];
    const q = search.trim().toLowerCase();
    return groups.filter(g => {
      if (status !== 'all' && g.status !== status) return false;
      if (q && !g.name.toLowerCase().includes(q) && !g.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [groups, search, status]);

  return (
    <section className="admin-groups">
      <header className="admin-groups-header">
        <div>
          <h2>Group Moderation</h2>
          <p className="muted">
            List scoped groups, inspect status, and disable or restore groups with an audit reason.
          </p>
        </div>
        <button type="button" onClick={() => load()} disabled={busy}>
          {busy ? 'Loading…' : groups ? 'Refresh' : 'Load groups'}
        </button>
      </header>

      {message && (
        <p role="status" className="admin-groups-status">
          {message}
        </p>
      )}

      {groups && (
        <div className="admin-groups-filters">
          <input
            type="search"
            placeholder="Filter by group name or ID"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select value={status} onChange={e => setStatus(e.target.value as 'all' | Group['status'])}>
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="forming">Forming</option>
            <option value="disabled">Disabled</option>
          </select>
        </div>
      )}

      {pending && (
        <div className="admin-groups-confirm" role="dialog" aria-label="Confirm group moderation">
          <h3>
            {pending.action === 'disable' ? 'Disable' : 'Restore'} "{pending.groupName}"
          </h3>
          {pending.action === 'disable' && (
            <p className="admin-groups-warning">
              Disabling this group blocks newly authorized group operations. Existing calls, live
              connections and queued notifications may continue until separate cross-service
              enforcement is implemented.
            </p>
          )}
          <label>
            Reason (required)
            <textarea
              rows={3}
              maxLength={1000}
              value={pending.reason}
              onChange={e => setPending({ ...pending, reason: e.target.value })}
              placeholder="Enter moderation reason"
            />
          </label>
          {pending.submitted && !pending.reason.trim() && (
            <p className="admin-groups-error">A non-empty reason is required.</p>
          )}
          <div className="admin-groups-actions">
            <button type="button" onClick={submitModeration} disabled={busy}>
              {busy ? 'Submitting…' : `Confirm ${pending.action}`}
            </button>
            <button type="button" onClick={() => setPending(undefined)} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {groups && visible.length === 0 && <p className="muted">No groups match the current filter.</p>}

      {visible.length > 0 && (
        <ul className="admin-groups-list">
          {visible.map(group => (
            <li key={group.id} className="admin-groups-item">
              <div>
                <strong>{group.name}</strong>{' '}
                <span className={`badge badge-${group.status}`}>{group.status}</span>
                <div className="muted">
                  ID: <code>{group.id}</code> · Members: {group.memberCount} · Currency:{' '}
                  {group.currency}
                </div>
              </div>
              <div>
                {group.status === 'disabled' ? (
                  <button
                    type="button"
                    onClick={() => openConfirmation(group, 'restore')}
                    disabled={busy}
                  >
                    Restore
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => openConfirmation(group, 'disable')}
                    disabled={busy}
                  >
                    Disable
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {cursor && (
        <button type="button" onClick={() => load(cursor)} disabled={busy}>
          {busy ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
