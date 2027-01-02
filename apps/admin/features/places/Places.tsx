import { useState, type FormEvent } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { Dialog } from '../../../../packages/browser/ui';
import { GeographicMap } from '../../../../packages/browser/GeographicMap';
import { mapsLink } from '../../../../packages/location-ui/geographic';
import { useFirstVisit } from '../useFirstVisit';
import { placePreviewMarker } from './place-preview';

type Place = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  active: boolean;
};
const empty = { name: '', address: '', latitude: '', longitude: '' };
const ignoreMapVisibility = () => {};

/** Keep the list of places that members see while creating an event. */
export function Places() {
  const [places, setPlaces] = useState<Place[]>();
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState<Place>();
  const [formOpen, setFormOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const preview = placePreviewMarker(draft.latitude, draft.longitude, draft.name);

  useFirstVisit(() => void run());

  /** Run one request, then show the list again. */
  async function run(action?: () => Promise<unknown>, done = '') {
    setBusy(true);
    setMessage('');

    try {
      await action?.();
      setPlaces((await api<{ items: Place[] }>('/admin/places')).items);
      setMessage(done);

      if (action) {
        setDraft(empty);
        setEditing(undefined);
        setFormOpen(false);
      }
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) setPlaces(undefined);
      setMessage(error instanceof HttpError && error.status === 409
        ? 'A place with this name and address already exists.'
        : feedback(error));
    } finally {
      setBusy(false);
    }
  }

  /** Add the drafted place, or save the one being changed. */
  function save(event: FormEvent) {
    event.preventDefault();
    const body = {
      name: draft.name.trim(),
      address: draft.address.trim(),
      latitude: Number(draft.latitude),
      longitude: Number(draft.longitude),
    };

    void run(
      () => editing
        ? api('/admin/places/' + editing.id, 'PUT', { ...body, active: editing.active })
        : api('/admin/places', 'POST', body),
      'Place saved.',
    );
  }

  /** Fill the form with an existing place. */
  function edit(place: Place) {
    setEditing(place);
    setDraft({
      name: place.name,
      address: place.address,
      latitude: String(place.latitude),
      longitude: String(place.longitude),
    });
  }

  return (
    <section>
      <h2>Recommended places</h2>
      <div className="admin-tools">
        <button type="button" className="admin-outline" disabled={busy} onClick={() => void run()}>
          {places ? 'Refresh' : 'Load places'}
        </button>
        <button type="button" disabled={busy || !places} onClick={() => { setDraft(empty); setEditing(undefined); setFormOpen(true); }}>Add place</button>
      </div>
      <p role="status">{busy ? 'Working…' : message}</p>

      {places && formOpen && <Dialog title={editing ? 'Edit place' : 'Add a place'} onClose={() => { if (!busy) setFormOpen(false); }}>
        <form className="admin-catalog-form" onSubmit={save}>
          {(['name', 'address', 'latitude', 'longitude'] as const).map(field => {
            const number = field === 'latitude' || field === 'longitude';
            const limit = field === 'latitude' ? 90 : 180;

            return (
              <label key={field}>
                {field[0].toUpperCase() + field.slice(1)}
                <input
                  required
                  disabled={busy}
                  {...(number
                    ? { type: 'number', step: 'any', min: -limit, max: limit }
                    : { maxLength: field === 'name' ? 80 : 110 })}
                  value={draft[field]}
                  onChange={event => setDraft({ ...draft, [field]: event.target.value })}
                />
              </label>
            );
          })}
          {preview && <section className="admin-place-preview" aria-label="Recommended place preview">
            <GeographicMap subject="place" foreground={ignoreMapVisibility} markers={[preview]} />
            <p>Coordinates · {preview.latitude}, {preview.longitude}</p>
            <a href={mapsLink(preview)} target="_blank" rel="noreferrer">Open coordinates in Maps</a>
            <small>OpenFreeMap can see the area viewed.</small>
          </section>}
          <button disabled={busy || !draft.name.trim() || !draft.address.trim()}>Save place</button>
          <button type="button" className="admin-outline" disabled={busy} onClick={() => setFormOpen(false)}>Cancel</button>
        </form>
      </Dialog>}

      {places && !places.length && (
        <p>No places yet. Places you add are suggested when members plan events.</p>
      )}

      {places && <article>
        <table>
          <thead><tr><th>Place</th><th>Address</th><th>Coordinates</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{places.map(place => <tr key={place.id}>
            <th scope="row">{place.name}</th><td>{place.address}</td><td>{place.latitude}, {place.longitude}</td>
            <td><span className={'admin-pill ' + (place.active ? 'admin-pill-active' : 'admin-pill-disabled')}>{place.active ? 'Active' : 'Hidden'}</span></td>
            <td>
              <button type="button" className="admin-outline" disabled={busy} onClick={() => { edit(place); setFormOpen(true); }}>Edit</button>
              <button type="button" className="admin-outline" disabled={busy} onClick={() => {
                const { id, ...body } = place;
                void run(() => api('/admin/places/' + id, 'PUT', { ...body, active: !place.active }), place.active ? 'Members no longer see this place.' : 'Members see this place again.');
              }}>{place.active ? 'Hide' : 'Show'}</button>
            </td>
          </tr>)}</tbody>
        </table>
      </article>}
    </section>
  );
}
