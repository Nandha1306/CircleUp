import { useContext, useState, type FormEvent } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
import { WorkspaceNavigation } from '../../../../packages/browser/Workspace';
import { useFirstVisit } from '../useFirstVisit';

type Region = { code: string; name: string };
type Organization = { id: string; name: string; region: string };

/** Maintain school and club names used by organization-scoped policies. */
export function Organizations() {
  const navigate = useContext(WorkspaceNavigation);
  const [regions, setRegions] = useState<Region[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>();
  const [draft, setDraft] = useState({ id: '', name: '', region: '' });
  const [formOpen, setFormOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useFirstVisit(() => void load());

  async function load(action?: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await action?.();
      const [regionResult, organizationResult] = await Promise.all([
        api<{ items: Region[] }>('/admin/regions'),
        api<{ items: Organization[] }>('/admin/organizations'),
      ]);
      setRegions(regionResult.items);
      setOrganizations(organizationResult.items);
      setDraft({ id: '', name: '', region: regionResult.items[0]?.code ?? '' });
      if (action) {
        setFormOpen(false);
        setMessage('Organization saved.');
      }
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) setOrganizations(undefined);
      setMessage(error instanceof HttpError && error.status === 409
        ? 'An organization with this name already exists in that region.'
        : feedback(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const action = draft.id
      ? () => api('/admin/organizations/' + draft.id, 'PUT', { name: draft.name.trim() })
      : () => api('/admin/organizations', 'POST', { name: draft.name.trim(), region: draft.region });
    void load(action);
  }

  return <section>
    <h2>Organisations</h2>
    <div className="admin-tools">
      <button type="button" className="admin-outline" disabled={busy} onClick={() => void load()}>
        {organizations ? 'Refresh' : 'Load organisations'}
      </button>
      <button type="button" disabled={busy || !organizations} onClick={() => {
        setDraft({ id: '', name: '', region: regions[0]?.code ?? '' });
        setFormOpen(true);
      }}>Add organisation</button>
    </div>
    <p role="status">{busy ? 'Working…' : message}</p>
    {organizations && <>
      {!organizations.length && <p>No organisations yet. Add a school or club to give it its own rules.</p>}
      <article>
        <table>
          <thead><tr><th>Name</th><th>Region</th><th>Actions</th></tr></thead>
          <tbody>{organizations.map(item => <tr key={item.id}>
            <th scope="row">{item.name}</th><td>{regions.find(region => region.code === item.region)?.name ?? item.region}</td>
            <td>
              <button className="admin-outline" type="button" disabled={busy} onClick={() => { setDraft(item); setFormOpen(true); }}>Edit</button>
              <button className="admin-outline" type="button" disabled={busy} onClick={() => navigate?.('Rules')}>Rules</button>
            </td>
          </tr>)}</tbody>
        </table>
      </article>
      {formOpen && <Dialog title={draft.id ? 'Edit organisation' : 'Add organisation'} onClose={() => setFormOpen(false)}>
        <form onSubmit={save} className="admin-catalog-form">
          <label>Organisation name<input required maxLength={120} disabled={busy} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label>Region<select required disabled={busy || Boolean(draft.id)} value={draft.region} onChange={event => setDraft({ ...draft, region: event.target.value })}>
            {regions.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
          </select></label>
          <button disabled={busy || !draft.name.trim() || !draft.region}>{draft.id ? 'Save changes' : 'Add organisation'}</button>
          <button type="button" className="admin-outline" disabled={busy} onClick={() => setFormOpen(false)}>Cancel</button>
        </form>
      </Dialog>}
    </>}
  </section>;
}
