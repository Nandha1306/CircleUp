import { useState, type FormEvent } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { useFirstVisit } from '../useFirstVisit';

type Region = { code: string; name: string };
type Organization = { id: string; name: string; region: string };

/** Keep the names behind the region codes and organization ids used by the settings pages. */
export function Organizations() {
  const [regions, setRegions] = useState<Region[]>();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [region, setRegion] = useState({ code: '', name: '' });
  const [organization, setOrganization] = useState({ id: '', name: '', region: '' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useFirstVisit(() => void run());

  /** Run one request, then show both lists again. */
  async function run(action?: () => Promise<unknown>, done = '') {
    setBusy(true);
    setMessage('');

    try {
      await action?.();
      const [first, second] = await Promise.all([
        api<{ items: Region[] }>('/admin/regions'),
        api<{ items: Organization[] }>('/admin/organizations'),
      ]);
      setRegions(first.items);
      setOrganizations(second.items);
      setRegion({ code: '', name: '' });
      setOrganization({ id: '', name: '', region: first.items[0]?.code ?? '' });
      setMessage(done);
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) setRegions(undefined);
      setMessage(error instanceof HttpError && error.status === 409
        ? 'An organization with this name already exists in that region.'
        : feedback(error));
    } finally {
      setBusy(false);
    }
  }

  /** Add a region, or give an existing code a new name. */
  function saveRegion(event: FormEvent) {
    event.preventDefault();
    void run(() => api('/admin/regions/' + region.code, 'PUT', { name: region.name.trim() }), 'Region saved.');
  }

  /** Add an organization, or rename the chosen one. */
  function saveOrganization(event: FormEvent) {
    event.preventDefault();
    const name = organization.name.trim();

    void run(
      () => organization.id
        ? api('/admin/organizations/' + organization.id, 'PUT', { name })
        : api('/admin/organizations', 'POST', { name, region: organization.region }),
      'Organization saved.',
    );
  }

  return (
    <section>
      <h2>Regions and organizations</h2>
      <button type="button" disabled={busy} onClick={() => run()}>
        {regions ? 'Refresh' : 'Load lists'}
      </button>
      <p role="status">{busy ? 'Working…' : message}</p>

      {regions && (
        <>
          <h3>Regions</h3>
          <ul>
            {regions.map(item => (
              <li key={item.code}>
                {item.code} · {item.name}{' '}
                <button type="button" disabled={busy} onClick={() => setRegion(item)}>
                  Rename {item.name}
                </button>
              </li>
            ))}
          </ul>
          <form onSubmit={saveRegion}>
            <label>
              Region code
              <input
                required
                pattern="[A-Z]{2}"
                title="Two capital letters, such as IN"
                disabled={busy}
                value={region.code}
                onChange={event => setRegion({ ...region, code: event.target.value.toUpperCase() })}
              />
            </label>
            <label>
              Region name
              <input
                required
                maxLength={80}
                disabled={busy}
                value={region.name}
                onChange={event => setRegion({ ...region, name: event.target.value })}
              />
            </label>
            <button disabled={busy || !region.name.trim()}>Save region</button>
          </form>

          <h3>Organizations</h3>
          {!organizations.length && (
            <p>No organizations yet. Add a school or club to give it its own rules.</p>
          )}
          <ul>
            {organizations.map(item => (
              <li key={item.id}>
                {item.name} · {item.region} · <code>{item.id}</code>{' '}
                <button type="button" disabled={busy} onClick={() => setOrganization(item)}>
                  Rename {item.name}
                </button>
              </li>
            ))}
          </ul>
          <form onSubmit={saveOrganization}>
            <label>
              Organization name
              <input
                required
                maxLength={120}
                disabled={busy}
                value={organization.name}
                onChange={event => setOrganization({ ...organization, name: event.target.value })}
              />
            </label>
            <label>
              Region
              <select
                disabled={busy || Boolean(organization.id)}
                value={organization.region}
                onChange={event => setOrganization({ ...organization, region: event.target.value })}
              >
                {regions.map(item => (
                  <option key={item.code} value={item.code}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy || !organization.name.trim()}>
              {organization.id ? 'Save new name' : 'Add organization'}
            </button>
          </form>
        </>
      )}
    </section>
  );
}
