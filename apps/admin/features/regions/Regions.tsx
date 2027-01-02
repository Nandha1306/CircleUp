import { useContext, useState, type FormEvent } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
import { WorkspaceNavigation } from '../../../../packages/browser/Workspace';
import { Editor } from '../policies/Editor';
import { useFirstVisit } from '../useFirstVisit';

type Region = { code: string; name: string };

/** The region catalog accepts only the display name; scoped rules have other routes. */
export function saveRegionName(code: string, name: string) {
  return api('/admin/regions/' + encodeURIComponent(code), 'PUT', { name: name.trim() });
}

/** Rename geographic regions; policy values remain owned by the Rules page. */
export function Regions() {
  const navigate = useContext(WorkspaceNavigation);
  const [regions, setRegions] = useState<Region[]>();
  const [editing, setEditing] = useState<Region>();
  const [editMode, setEditMode] = useState<'add' | 'edit'>();
  const [policyRegion, setPolicyRegion] = useState<Region>();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useFirstVisit(() => void load());

  async function load(action?: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await action?.();
      setRegions((await api<{ items: Region[] }>('/admin/regions')).items);
      if (action) {
        setEditing(undefined);
        setEditMode(undefined);
        setName('');
        setMessage('Region name saved.');
      }
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) setRegions(undefined);
      setMessage(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const code = editing.code;
    const nextName = name.trim();
    void load(() => saveRegionName(code, nextName));
  }

  function closeEditor() {
    if (busy) return;
    setEditing(undefined);
    setEditMode(undefined);
  }

  return <section className="admin-regions">
    <h2>Regions</h2>
    <div className="admin-tools"><button type="button" disabled={busy} onClick={() => {
      setEditing({ code: '', name: '' });
      setEditMode('add');
      setName('');
      setMessage('');
    }}>Add region</button></div>
    <p role="status">{busy ? 'Working…' : message}</p>
    {regions && <article>
      <table>
        <thead><tr><th>Region</th><th>Code</th><th>Action</th></tr></thead>
        <tbody>{regions.map(region => <tr key={region.code}>
          <th scope="row">{region.name}</th><td>{region.code}</td>
          <td>
            <button className="admin-outline" type="button" disabled={busy} onClick={() => {
              setEditing(region);
              setEditMode('edit');
              setName(region.name);
              setMessage('');
            }}>Edit name</button>
            <button className="admin-outline" type="button" disabled={busy} onClick={() => setPolicyRegion(region)}>Edit rules</button>
          </td>
        </tr>)}</tbody>
      </table>
      {!regions.length && <p>No regions are available.</p>}
    </article>}
    <p className="admin-region-policy">Region names and scoped policies are saved separately. The Rules page also supports other policy settings.</p>
    {policyRegion && <article className="admin-region-policies" key={policyRegion.code}>
      <h3>Rules for {policyRegion.name}</h3>
      <p>Age, location sharing and call rules save separately. The call rule applies to audio and video together.</p>
      <div className="admin-region-policy-grid">
        <section><h4>Age</h4><Editor domain="identity" regionCode={policyRegion.code} /></section>
        <section><h4>Location sharing</h4><Editor domain="location" regionCode={policyRegion.code} /></section>
        <section><h4>Calls (audio and video)</h4><Editor domain="calls" regionCode={policyRegion.code} /></section>
      </div>
      <button type="button" className="admin-outline" onClick={() => navigate?.('Rules')}>Open all Rules</button>
      <button type="button" className="admin-outline" onClick={() => setPolicyRegion(undefined)}>Close rules</button>
    </article>}
    {editing && <Dialog title={editMode === 'edit' ? 'Edit region' : 'Add region'} onClose={closeEditor}>
      <form className="admin-region-dialog" onSubmit={save}>
        {editMode === 'add' && <label>Code<input required pattern="[A-Z]{2}" title="Two capital letters, such as IN" maxLength={2} disabled={busy} value={editing.code} onChange={event => setEditing({ ...editing, code: event.target.value.toUpperCase() })} /></label>}
        <label>Name<input required maxLength={80} disabled={busy} autoFocus value={name} onChange={event => setName(event.target.value)} /></label>
        <div><button type="button" className="admin-outline" disabled={busy} onClick={closeEditor}>Cancel</button><button disabled={busy || !name.trim() || !editing.code}>Save region</button></div>
      </form>
    </Dialog>}
  </section>;
}
