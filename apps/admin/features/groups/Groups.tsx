import { useMemo, useState } from 'react';
import { useFirstVisit } from '../useFirstVisit';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
import { memberCount } from '../../../../packages/groups-ui/member-count';

type Group = {
  id: string;
  name: string;
  currency: string;
  status: 'forming' | 'active' | 'disabled';
  ownerId: string;
  memberCount: number;
  region: string;
  organizationId: string | null;
};

type Organization = { id: string; name: string; region: string };
type OrganizationEdit = {
  groupId: string;
  groupName: string;
  region: string;
  organizationId: string | null;
  options: Organization[];
  reason: string;
  key: string;
  submitted: boolean;
};
type OrganizationStudents = {
  items: { groupId: string; groupName: string; students: { userId: string; displayName: string }[] }[];
  truncated: boolean;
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
    typeof group.memberCount === 'number' &&
    typeof group.region === 'string' && /^[A-Z]{2}$/.test(group.region) &&
    (group.organizationId === null || typeof group.organizationId === 'string' && uuid.test(group.organizationId))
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

/** The forms open above the table, so bring a new one into view and start reading there. */
const focusOnOpen = (form: HTMLElement | null) => form?.focus();

export function Groups() {
  const [groups, setGroups] = useState<Group[]>();
  const [cursor, setCursor] = useState<string>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'all' | Group['status']>('all');
  const [pending, setPending] = useState<Confirmation>();
  const [organizationEdit, setOrganizationEdit] = useState<OrganizationEdit>();
  const [organizationStudents, setOrganizationStudents] = useState<{ name: string; value: OrganizationStudents }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [openId, setOpenId] = useState('');
  // Names only decorate the table; ids are shown when this admin may not read them.
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [organizations, setOrganizations] = useState<Record<string, string>>({});

  useFirstVisit(() => void load());

  /** Look up owner and organization names for the loaded rows. */
  function decorate(items: Group[]) {
    if (!items.length) return;
    void api<{ items: { id: string; displayName: string }[] }>('/admin/users/names', 'POST', { ids: [...new Set(items.map(group => group.ownerId))] })
      .then(result => setOwners(old => ({ ...old, ...Object.fromEntries(result.items.map(item => [item.id, item.displayName])) })))
      .catch(() => {});

    if (!items.some(group => group.organizationId)) return;
    void api<{ items: Organization[] }>('/admin/groups/organizations')
      .then(result => setOrganizations(Object.fromEntries(result.items.map(item => [item.id, item.name]))))
      .catch(() => {});
  }

  function clearProtected(text: string) {
    setGroups(undefined);
    setCursor(undefined);
    setPending(undefined);
    setOrganizationEdit(undefined);
    setOrganizationStudents(undefined);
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
      decorate(raw.items);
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

  async function openOrganization(group: Group) {
    setBusy(true);
    setMessage('');
    try {
      const result = await api<unknown>('/admin/groups/organizations');
      if (!result || typeof result !== 'object' || !Array.isArray((result as { items?: unknown }).items)) {
        throw new Error('Unexpected organization list response.');
      }
      const options = (result as { items: unknown[] }).items.filter((item): item is Organization =>
        !!item && typeof item === 'object' &&
        typeof (item as Organization).id === 'string' && uuid.test((item as Organization).id) &&
        typeof (item as Organization).name === 'string' &&
        typeof (item as Organization).region === 'string' && /^[A-Z]{2}$/.test((item as Organization).region),
      );
      setOrganizationEdit({
        groupId: group.id, groupName: group.name, region: group.region,
        organizationId: group.organizationId, options, reason: '', key: crypto.randomUUID(), submitted: false,
      });
    } catch (error) {
      if (!authDenied(error)) setMessage(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitOrganization() {
    if (!organizationEdit) return;
    const reason = organizationEdit.reason.trim();
    if (!reason) {
      setOrganizationEdit({ ...organizationEdit, submitted: true });
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const updated = await api<unknown>(
        `/admin/groups/${encodeURIComponent(organizationEdit.groupId)}/organization`,
        'PUT',
        { organizationId: organizationEdit.organizationId, reason },
        organizationEdit.key,
      );
      if (!validGroup(updated)) throw new Error('Unexpected response from organization endpoint.');
      setGroups(previous => previous?.map(group => group.id === updated.id ? updated : group));
      setOrganizationEdit(undefined);
      setMessage(`Organization assignment saved for ${updated.name}.`);
    } catch (error) {
      if (!authDenied(error)) setMessage(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  async function showStudents(group: Group) {
    if (!group.organizationId) return;
    setBusy(true);
    setMessage('');
    try {
      const value = await api<OrganizationStudents>(
        `/admin/groups/organizations/${encodeURIComponent(group.organizationId)}/students`,
      );
      setOrganizationStudents({ name: group.organizationId, value });
    } catch (error) {
      if (!authDenied(error)) setMessage(feedback(error));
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

  const opened = groups?.find(group => group.id === openId);

  return (
    <section className="admin-groups">
      <div className="admin-tools">
        {groups && (
          <>
            <label className="admin-find">Find a group
              <input type="search" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
            <label className="admin-find">Status
              <select value={status} onChange={e => setStatus(e.target.value as 'all' | Group['status'])}>
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="forming">Forming</option>
                <option value="disabled">Disabled</option>
              </select>
            </label>
          </>
        )}
        <button type="button" className="admin-soft" onClick={() => load()} disabled={busy}>
          {busy ? 'Loading…' : groups ? 'Refresh' : 'Load groups'}
        </button>
      </div>

      {message && <p role="status">{message}</p>}

      {pending && (
        <Dialog key={pending.key} title={`${pending.action === 'disable' ? 'Disable' : 'Restore'} “${pending.groupName}”`} onClose={() => setPending(undefined)}>
          <div className="admin-groups-confirm">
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
        </Dialog>
      )}

      {organizationEdit && (
        <Dialog key={organizationEdit.key} title={`Organization for “${organizationEdit.groupName}”`} onClose={() => setOrganizationEdit(undefined)}>
          <div className="admin-groups-confirm">
          <p className="muted">Current region: {organizationEdit.region}. Moving to another region requires permission for both regions.</p>
          <label>
            Destination organization
            <select
              value={organizationEdit.organizationId ?? ''}
              onChange={event => setOrganizationEdit({ ...organizationEdit, organizationId: event.target.value || null })}
              disabled={busy}
            >
              <option value="">No organization</option>
              {organizationEdit.options.map(organization => (
                <option key={organization.id} value={organization.id}>{organization.name} ({organization.region})</option>
              ))}
            </select>
          </label>
          <label>
            Reason (required)
            <textarea rows={3} maxLength={1000} value={organizationEdit.reason}
              onChange={event => setOrganizationEdit({ ...organizationEdit, reason: event.target.value })}
              placeholder="Enter organization change reason" />
          </label>
          {organizationEdit.submitted && !organizationEdit.reason.trim() &&
            <p className="admin-groups-error">A non-empty reason is required.</p>}
          <div className="admin-groups-actions">
            <button type="button" onClick={submitOrganization} disabled={busy}>{busy ? 'Saving…' : 'Save organization'}</button>
            <button type="button" onClick={() => setOrganizationEdit(undefined)} disabled={busy}>Cancel</button>
          </div>
          </div>
        </Dialog>
      )}

      {organizationStudents && (
        <section key={organizationStudents.name} ref={focusOnOpen} tabIndex={-1}
          className="admin-groups-confirm" aria-label="Organization students">
          <h3>Students in organization {organizationStudents.name}</h3>
          {organizationStudents.value.items.map(group => (
            <div key={group.groupId}>
              <strong>{group.groupName}</strong>
              <ul>{group.students.map(student => <li key={student.userId}>{student.displayName}</li>)}</ul>
            </div>
          ))}
          {organizationStudents.value.truncated && <p className="muted">Showing the first 5,000 students.</p>}
          <button type="button" onClick={() => setOrganizationStudents(undefined)}>Close student list</button>
        </section>
      )}

      {groups && visible.length === 0 && <p>No groups match the current filter.</p>}

      {visible.length > 0 && (
        <table>
          <thead>
            <tr><th>Group</th><th>Owner</th><th>Region or organization</th><th>People</th><th>Status</th><th><span className="admin-hidden">Action</span></th></tr>
          </thead>
          <tbody>
            {visible.map(group => (
              <tr key={group.id}>
                <th scope="row">{group.name}</th>
                <td>{owners[group.ownerId] ?? <code>{group.ownerId.slice(0, 8)}</code>}</td>
                <td>{group.organizationId ? organizations[group.organizationId] ?? group.organizationId.slice(0, 8) : group.region}</td>
                <td>{group.memberCount}</td>
                <td><span className={'admin-pill admin-pill-' + group.status}>{group.status}</span></td>
                <td>
                  <button type="button" className="admin-soft" aria-expanded={openId === group.id} aria-label={'Open ' + group.name}
                    onClick={() => setOpenId(openId === group.id ? '' : group.id)}>Open</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {opened && (
        <article className="admin-group-details" aria-label="Group details">
          <div>
            <h3>{opened.name}</h3>
            <dl>
              <div><dt>Owner</dt><dd>{owners[opened.ownerId] ?? opened.ownerId}</dd></div>
              <div><dt>Members</dt><dd>{memberCount(opened.memberCount)}</dd></div>
              <div><dt>Region</dt><dd>{opened.region}</dd></div>
              <div><dt>Organisation</dt><dd>{opened.organizationId ? organizations[opened.organizationId] ?? opened.organizationId : 'None'}</dd></div>
              <div><dt>Currency</dt><dd>{opened.currency}</dd></div>
              <div><dt>Status</dt><dd>{opened.status}</dd></div>
            </dl>
            <code>{opened.id}</code>
          </div>
          <aside>
            <h4>Actions</h4>
            <button type="button" className="admin-outline" onClick={() => void openOrganization(opened)} disabled={busy}>Change organisation</button>
            {opened.organizationId && <button type="button" className="admin-outline" onClick={() => void showStudents(opened)} disabled={busy}>View school students</button>}
            {opened.status === 'disabled' ? (
              <button type="button" onClick={() => openConfirmation(opened, 'restore')} disabled={busy}>Restore</button>
            ) : (
              <button type="button" className="admin-danger" onClick={() => openConfirmation(opened, 'disable')} disabled={busy}>Disable</button>
            )}
          </aside>
        </article>
      )}

      {cursor && (
        <button type="button" className="admin-soft" onClick={() => load(cursor)} disabled={busy}>
          {busy ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
