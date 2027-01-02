import { useState, type CSSProperties } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { useFirstVisit } from '../useFirstVisit';
import { Editor, type Domain, type View } from './Editor';

const domains: Domain[] = ['identity', 'groups', 'media', 'location', 'expenses', 'events', 'calls'];

/** One numeric rule: where it lives and how one press of − or + changes it. */
type Rule = { domain: Domain; name: string; label: string; step: number; scale?: number; unit?: string };

const sections: { title: string; column: number; rules: Rule[] }[] = [
  { title: 'Group size', column: 1, rules: [
    { domain: 'groups', name: 'groupMin', label: 'Smallest group', step: 1 },
    { domain: 'groups', name: 'groupMax', label: 'Largest group', step: 1 },
  ] },
  { title: 'Age', column: 1, rules: [
    { domain: 'identity', name: 'registrationAgeMin', label: 'Youngest to sign up', step: 1 },
    { domain: 'identity', name: 'registrationAgeMax', label: 'Oldest to sign up', step: 1 },
    { domain: 'groups', name: 'joinAgeMin', label: 'Youngest to join a group', step: 1 },
    { domain: 'groups', name: 'joinAgeMax', label: 'Oldest to join a group', step: 1 },
  ] },
  { title: 'Limits', column: 2, rules: [
    { domain: 'media', name: 'imageMaxBytes', label: 'Largest photo', step: 1, scale: 1e6, unit: 'MB' },
    { domain: 'media', name: 'groupStorageMaxBytes', label: 'Storage per group', step: 100, scale: 1e6, unit: 'MB' },
    { domain: 'calls', name: 'callMaxParticipants', label: 'People in a call', step: 1 },
    { domain: 'calls', name: 'callMaxSeconds', label: 'Longest call', step: 5, scale: 60, unit: 'min' },
    { domain: 'location', name: 'maxShareSeconds', label: 'Longest location share', step: 15, scale: 60, unit: 'min' },
    { domain: 'location', name: 'pinLifetimeSeconds', label: 'A sent spot stays', step: 1, scale: 3600, unit: 'hours' },
  ] },
];

const features: { domain: Domain; label: string; chip: string; valueField?: string }[] = [
  { domain: 'groups', label: 'Chat', chip: 'Chat', valueField: 'chatEnabled' },
  { domain: 'location', label: 'Location', chip: 'Map' },
  { domain: 'expenses', label: 'Money', chip: 'Money' },
  { domain: 'media', label: 'Photos', chip: 'Photos' },
  { domain: 'events', label: 'Events', chip: 'Events' },
  { domain: 'calls', label: 'Calls', chip: 'Start call' },
];

/** What one service returned for the chosen scope, plus the unsaved values. */
type Loaded = { saved?: View; values?: View['values']; problem?: string };

/** True when the draft differs from what the server last returned. */
export function changed({ saved, values }: Loaded): boolean {
  return Boolean(saved && values) &&
    Object.entries(values!).some(([name, value]) => saved!.values[name] !== value);
}

/** Every service's rules for one scope on one page; each service is still saved on its own. */
export function Rules() {
  const [scope, choose] = useState('global');
  const [places, list] = useState<{ value: string; label: string }[]>([]);
  const [rules, keep] = useState<Partial<Record<Domain, Loaded>>>({});
  const [reason, explain] = useState('');
  const [busy, wait] = useState(false);
  const [message, report] = useState('');

  /** Read every service's policy; one that refuses only disables its own rows. */
  async function load(next: string) {
    const [type, id] = next.split(':');
    const query = new URLSearchParams({ scopeType: type, ...(id && { scopeId: id }) });
    choose(next);
    keep({});
    explain('');
    report('');
    wait(true);

    const results = await Promise.all(domains.map(async (domain): Promise<[Domain, Loaded]> => {
      try {
        const view = await api<View>(`/admin/policies/${domain}?${query}`);

        // A reply for another scope must never become an editable draft.
        if (view.scope.type !== type || view.scope.id !== id || !view.version || !view.values) {
          return [domain, { problem: 'Response does not match this scope.' }];
        }

        return [domain, { saved: view, values: view.values }];
      } catch (error) {
        return [domain, { problem: feedback(error) }];
      }
    }));

    keep(Object.fromEntries(results));
    wait(false);
  }

  useFirstVisit(() => {
    void load('global');
    void api<{ items: { code: string; name: string }[] }>('/admin/regions')
      .then(({ items }) => list(old => [...old, ...items.map(item => ({ value: 'region:' + item.code, label: item.name }))]))
      .catch(() => {});
    void api<{ items: { id: string; name: string }[] }>('/admin/organizations')
      .then(({ items }) => list(old => [...old, ...items.map(item => ({ value: 'organization:' + item.id, label: item.name }))]))
      .catch(() => {});
  });

  /** Change one value in one service's draft. */
  function edit(domain: Domain, name: string, value: number | boolean) {
    keep(all => ({ ...all, [domain]: { ...all[domain], values: { ...all[domain]!.values, [name]: value } } }));
  }

  const dirty = domains.filter(domain => changed(rules[domain] ?? {}));

  /** Save each changed service with the version it was read at, and say which ones failed. */
  async function publish() {
    wait(true);
    report('');
    const failed: string[] = [];

    for (const domain of dirty) {
      const { saved, values } = rules[domain]!;

      try {
        const view = await api<View>(
          '/admin/policies/' + domain,
          'PUT',
          { scope: saved!.scope, expectedVersion: saved!.version, values, reason: reason.trim() },
          crypto.randomUUID(),
        );
        keep(all => ({ ...all, [domain]: { saved: view, values: view.values } }));
      } catch (error) {
        const refused = error instanceof HttpError && [401, 403].includes(error.status);
        failed.push(domain);
        // The stored version is unknown now, so this service stays locked until a reload.
        keep(all => ({ ...all, [domain]: { problem: feedback(error) + (refused ? '' : ' Reload before saving again.') } }));
      }
    }

    if (!failed.length) explain('');
    report(failed.length ? 'Not saved: ' + failed.join(', ') + '.' : 'Saved. Live now.');
    wait(false);
  }

  /** One rule row with − and + around an editable number. */
  function row({ domain, name, label, step, scale = 1, unit }: Rule) {
    const raw = rules[domain]?.values?.[name];
    const value = typeof raw === 'number' && !Number.isNaN(raw) ? raw / scale : undefined;
    const set = (next: number) => edit(domain, name, Math.round(next * scale));
    const locked = busy || raw === undefined;

    return <li key={name}>
      <span>{label}{unit && ` (${unit})`}</span>
      <button type="button" aria-label={'Lower ' + label} disabled={locked || value === undefined || value - step <= 0} onClick={() => set(value! - step)}>−</button>
      <input type="number" aria-label={label} min={0} step="any" disabled={locked} value={value ?? ''} onChange={event => set(event.target.valueAsNumber)} />
      <button type="button" aria-label={'Raise ' + label} disabled={locked || value === undefined} onClick={() => set(value! + step)}>+</button>
    </li>;
  }

  const min = Number(rules.groups?.values?.groupMin) || 0;
  const max = Number(rules.groups?.values?.groupMax) || 0;
  const dots = Math.min(max, 24);
  const problems = domains.filter(domain => rules[domain]?.problem);

  return <section className="admin-rules">
    <label className="admin-scope">
      Rules for
      <select value={scope} disabled={busy} onChange={event => void load(event.target.value)}>
        <option value="global">Everyone</option>
        {places.map(place => <option key={place.value} value={place.value}>{place.label}</option>)}
      </select>
    </label>
    <button type="button" className="admin-soft" disabled={busy} onClick={() => void load(scope)}>Reload rules</button>
    {problems.map(domain => <p key={domain} role="alert">{domain}: {rules[domain]!.problem}</p>)}
    <div className="admin-rules-grid">
      {[1, 2].map(column => <div key={column}>
        {column === 2 && <>
          <h3>Features</h3>
          <ul>
            {features.map(({ domain, label, valueField = 'enabled' }) => <li key={domain}>
              <span>{label}</span>
              <input
                type="checkbox"
                role="switch"
                aria-label={label}
                disabled={busy || rules[domain]?.values?.[valueField] === undefined}
                checked={rules[domain]?.values?.[valueField] === true}
                onChange={event => edit(domain, valueField, event.target.checked)}
              />
            </li>)}
          </ul>
        </>}
        {sections.filter(section => section.column === column).map(section => <div key={section.title}>
          <h3>{section.title}</h3>
          <ul>{section.rules.map(row)}</ul>
        </div>)}
      </div>)}
      <aside aria-label="What members get">
        <h3>What members get</h3>
        <div className="admin-ring">
          <p><strong>{max ? `${min} to ${max}` : '—'}</strong>people in a group</p>
          {Array.from({ length: dots }, (_, index) => <i
            key={index}
            aria-hidden="true"
            data-needed={index < min || undefined}
            style={{ '--turn': `${(index * 360) / dots}deg` } as CSSProperties}
          />)}
        </div>
        <p className="admin-chips">
          <span>Circle</span>
          {features.filter(({ domain, valueField = 'enabled' }) => rules[domain]?.values?.[valueField] === true).map(({ chip }) => <span key={chip}>{chip}</span>)}
        </p>
        <p><strong>{dirty.length ? 'Not live yet' : 'Live now'}</strong></p>
        {dirty.length > 0 && <label>
          Reason for change
          <input maxLength={400} value={reason} onChange={event => explain(event.target.value)} />
        </label>}
        <button type="button" disabled={busy || !dirty.length || !reason.trim()} onClick={() => void publish()}>Make live now</button>
        <p role="status">{busy ? 'Working…' : message}</p>
        <small>No app update needed. The server checks every rule.</small>
      </aside>
    </div>
    <History />
  </section>;
}

/** The per-service editors, for history, restore and scopes that are not in the list. */
function History() {
  const [shown, show] = useState<Domain>('identity');

  return <details>
    <summary>History, restore and single-service editing</summary>
    <label>
      Service
      <select value={shown} onChange={event => show(event.target.value as Domain)}>
        {domains.map(domain => <option key={domain}>{domain}</option>)}
      </select>
    </label>
    {/* All stay mounted, so switching service keeps each draft. */}
    {domains.map(domain => <div key={domain} hidden={domain !== shown} aria-label={domain + ' policy'} role="group">
      <Editor domain={domain} />
    </div>)}
  </details>;
}
