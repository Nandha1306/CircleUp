import { useState, type FormEvent } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { useFirstVisit } from '../useFirstVisit';

type Place = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  active: boolean;
};
const empty = { name: '', address: '', latitude: '', longitude: '' };

/** Keep the list of places that members see while creating an event. */
export function Places() {
  const [places, setPlaces] = useState<Place[]>();
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState<Place>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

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
      <button type="button" disabled={busy} onClick={() => run()}>
        {places ? 'Refresh' : 'Load places'}
      </button>
      <p role="status">{busy ? 'Working…' : message}</p>

      {places && (
        <form onSubmit={save}>
          <h3>{editing ? 'Change ' + editing.name : 'Add a place'}</h3>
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
          <button disabled={busy || !draft.name.trim() || !draft.address.trim()}>Save place</button>
          {editing && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(undefined);
                setDraft(empty);
              }}
            >
              Cancel
            </button>
          )}
        </form>
      )}

      {places && !places.length && (
        <p>No places yet. Places you add are suggested when members plan events.</p>
      )}

      {places?.map(place => (
        <article key={place.id}>
          <strong>{place.name}</strong> {!place.active && '· hidden'}
          <p>
            {place.address} · {place.latitude}, {place.longitude}
          </p>
          <button type="button" disabled={busy} onClick={() => edit(place)}>
            Change
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const { id, ...body } = place;
              void run(
                () => api('/admin/places/' + id, 'PUT', { ...body, active: !place.active }),
                place.active ? 'Members no longer see this place.' : 'Members see this place again.',
              );
            }}
          >
            {place.active ? 'Hide' : 'Show'}
          </button>
        </article>
      ))}
    </section>
  );
}
