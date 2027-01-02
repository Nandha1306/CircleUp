import { useEffect, useRef, useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';
import { useFirstVisit } from '../useFirstVisit';

/** A policy as the server returns it, with the version used for safe saving. */
export type View = {
  scope: { type: string; id?: string };
  version: string;
  values: Record<string, number | boolean>;
};

/** The services that own editable policies. */
export type Domain = 'identity' | 'groups' | 'media' | 'location' | 'expenses' | 'events' | 'calls';

/** One past change of a policy. */
type PolicyHistory = {
  version: number;
  reason: string;
  createdAt: string;
  actorId: string;
  before: View;
  after: View;
};

/** The rules that restoring would change, as name, live value and restored value. */
export function differences(live: View['values'], restored: View['values']) {
  return Object.keys({ ...live, ...restored })
    .filter(name => live[name] !== restored[name])
    .map(name => [name, live[name], restored[name]] as const);
}

// Keep a separate draft per owner. Changing the scope invalidates its version.
/** Form to load, edit, save and roll back one service's policy. */
export function Editor({ domain }: { domain: Domain }) {
  const [scope, change] = useState('global');
  const [id, identify] = useState('');
  const [view, show] = useState<View>();
  const [reason, explain] = useState('');
  const [busy, wait] = useState(false);
  const [blocked, block] = useState(false);
  const [message, report] = useState('');
  const cached = useRef<{ path: string; etag: string; value: View } | undefined>(undefined);
  const [history, setHistory] = useState<PolicyHistory[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [restoring, setRestoring] = useState<PolicyHistory>();
  const path = '/admin/policies/' + domain;
  const [names, setNames] = useState<{ id: string; name: string }[]>([]);

  // Suggestions only: without this permission the id can still be typed.
  useEffect(() => {
    setNames([]);
    if (scope === 'global') return;

    let shown = true;
    const list = scope === 'region' ? '/admin/regions' : '/admin/organizations';

    void api<{ items: { id?: string; code?: string; name: string }[] }>(list)
      .then(({ items }) => {
        if (shown) setNames(items.map(item => ({ id: item.id ?? item.code!, name: item.name })));
      })
      .catch(() => {});

    return () => {
      shown = false;
    };
  }, [scope]);

  /** Forget the loaded policy, so it cannot be saved against another scope. */
  function reset() {
    cached.current = undefined;
    show(undefined);
    explain('');
    report('');
    setHistory([]);
    setCursor(undefined);
    setRestoring(undefined);
  }

  /** Check the reply is for the scope that was asked for. */
  function matchesScope(result: View) {
    const scopeId = scope === 'global' ? undefined : scope === 'organization' ? id.toLowerCase() : id;

    return result.scope.type === scope &&
      result.scope.id === scopeId &&
      Boolean(result.version) &&
      Boolean(result.values);
  }

  /** Load the change history, or older entries. */
  async function loadHistory(before?: string) {
    wait(true);

    try {
      const query = new URLSearchParams({ scopeType: scope });
      if (scope !== 'global') query.set('scopeId', id);
      if (before) query.set('before', before);
      const result = await api<{ items: PolicyHistory[]; nextCursor?: string }>(path + '/history?' + query);

      setHistory(old => before ? old.concat(result.items) : result.items);
      setCursor(result.nextCursor);
      report(before || result.items.length
        ? ''
        : 'Nothing here yet. Each time you make rules live, a version is saved here.');
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) reset();
      report(feedback(error));
    } finally {
      wait(false);
    }
  }

  /** Restore an earlier version as a new one. */
  async function restore(version: number) {
    if (!view || !reason.trim()) return;
    wait(true);

    try {
      const result = await api<View>(
        path + '/rollback',
        'POST',
        {
          scope: view.scope,
          version: 'v' + version,
          expectedVersion: view.version,
          reason: reason.trim(),
        },
        crypto.randomUUID(),
      );

      if (!matchesScope(result)) {
        reset();
        report('Response does not match this scope.');
        return;
      }

      cached.current = undefined;
      show(result);
      explain('');
      setHistory([]);
      setCursor(undefined);
      report('Previous values restored as a new version.');
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) reset();
      block(true);
      report('We couldn’t restore version ' + version + '. ' + feedback(error) + ' Reload before saving again.');
    } finally {
      wait(false);
    }
  }

  /** Load the policy, or save the edited values when "save" is true. */
  async function request(save: boolean) {
    wait(true);
    report('');

    try {
      const query = new URLSearchParams({ scopeType: scope });
      if (scope !== 'global') query.set('scopeId', id);
      const readPath = path + '?' + query;
      const previous = cached.current?.path === readPath ? cached.current : undefined;

      const result =
        save && view
          ? await api<View>(
              path,
              'PUT',
              {
                scope: view.scope,
                expectedVersion: view.version,
                values: view.values,
                reason: reason.trim(),
              },
              crypto.randomUUID(),
            )
          : await api<View>(readPath, 'GET', undefined, undefined, {
              etag: previous?.etag,
              cached: previous?.value,
              received: (etag, value) => {
                cached.current = { path: readPath, etag, value };
              },
            });

      // A mock or misrouted response for another scope must never become an editable draft.
      if (!matchesScope(result)) {
        reset();
        report('Response does not match this scope.');
        return;
      }

      if (save) cached.current = undefined;
      show(result);
      block(false);
      explain('');
      report(save ? 'Save acknowledged. Review the returned values.' : 'Policy loaded.');
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) reset();
      if (save) block(true);
      report(feedback(error) + (save ? ' Reload before saving again.' : ''));
    } finally {
      wait(false);
    }
  }

  // The history entry of the loaded version holds what is live, without unsaved edits.
  const live = history.find(entry => 'v' + entry.version === view?.version)?.after.values ?? view?.values;
  const changes = restoring && live ? differences(live, restoring.after.values) : [];

  return <>
    <form
      onSubmit={e => {
        e.preventDefault();
        void request(false);
      }}
    >
      <label>
        Scope
        <select
          disabled={busy}
          value={scope}
          onChange={e => {
            reset();
            identify('');
            change(e.target.value);
          }}
        >
          {['global', 'region', 'organization'].map(s => <option key={s}>{s}</option>)}
        </select>
      </label>
      {scope !== 'global' && <label>
        {scope === 'region' ? 'Region code' : 'Organization UUID'}
        <input
          required
          disabled={busy}
          list={'scope-names-' + domain}
          pattern={
            scope === 'region' ? '[A-Z]{2}' : '[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'
          }
          value={id}
          onChange={e => {
            reset();
            identify(e.target.value);
          }}
        />
        <datalist id={'scope-names-' + domain}>
          {names.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </datalist>
      </label>}
      <button disabled={busy}>{view ? 'Reload and discard edits' : 'Load policy'}</button>
    </form>
    {view && <form
      key={view.version}
      onSubmit={e => {
        e.preventDefault();
        void request(true);
      }}
    >
      <strong>Version {view.version}</strong>
      <fieldset disabled={busy || blocked}>
        {Object.entries(view.values).map(([name, value]) => <label key={name}>
          {name.replace(/([A-Z])/g, ' $1')}
          <input
            {...(typeof value === 'boolean'
              ? { type: 'checkbox', checked: value }
              : {
                  type: 'number',
                  required: true,
                  min: 1,
                  step: 1,
                  value: Number.isNaN(value) ? '' : value,
                })}
            onChange={e =>
              show({
                ...view,
                values: {
                  ...view.values,
                  [name]: typeof value === 'boolean' ? e.target.checked : e.target.valueAsNumber,
                },
              })
            }
          />
        </label>)}
        <label>
          Reason for change
          <input required maxLength={400} value={reason} onChange={e => explain(e.target.value)} />
        </label>
        <button disabled={!reason.trim()}>Save policy</button>
      </fieldset>
    </form>}
    {view && <section>
      <button disabled={busy} onClick={() => loadHistory()}>
        Load policy history
      </button>
      {history.map(entry => <article key={entry.version}>
        <p>
          v{entry.version} · {entry.createdAt} · {entry.reason}
        </p>
        <p>Actor {entry.actorId}</p>
        <p>
          Before {JSON.stringify(entry.before.values)} · After {JSON.stringify(entry.after.values)}
        </p>
        <button disabled={busy || blocked || !reason.trim()} onClick={() => setRestoring(entry)}>
          Restore version
        </button>
        {restoring?.version === entry.version && <div role="group" aria-label="Confirm restore">
          {changes.length ? <>
            <p>Restore version {entry.version}? It goes live right away.</p>
            <ul>
              {changes.map(([name, from, to]) => <li key={name}>
                {name.replace(/([A-Z])/g, ' $1')}: {String(from)} to {String(to)}
              </li>)}
            </ul>
            <button disabled={busy || blocked || !reason.trim()} onClick={() => {
              setRestoring(undefined);
              void restore(entry.version);
            }}>
              Restore
            </button>
          </> : <p>Nothing to restore. Version {entry.version} already matches the live rules.</p>}
          <button disabled={busy} onClick={() => setRestoring(undefined)}>Cancel</button>
        </div>}
      </article>)}
      {cursor && <button disabled={busy} onClick={() => loadHistory(cursor)}>
        More history
      </button>}
    </section>}
    <p role="status">{busy ? 'Working…' : message}</p>
  </>;
}

/** One audit log entry. */
type Entry = {
  id: string;
  occurredAt: string;
  action: string;
  resourceId: string;
  actorId: string;
  reason?: string;
};

// Audit is a shared, paginated feed. Only display evidence actually returned by the owner.
/** The admin audit log, loaded page by page. */
export function Audit() {
  const [entries, show] = useState<Entry[]>([]);
  const [cursor, next] = useState<string>();
  const [message, report] = useState('');
  const [busy, wait] = useState(false);

  useFirstVisit(() => void load());

  /** Load the first page, or the next one. */
  async function load(after?: string) {
    wait(true);

    try {
      const page = await api<{ items: Entry[]; nextCursor?: string }>(
        '/admin/audit' + (after ? '?cursor=' + encodeURIComponent(after) : ''),
      );

      show(after ? entries.concat(page.items) : page.items);
      next(page.nextCursor);
      report(page.items.length ? '' : 'No changes yet. Every admin action is saved here.');
    } catch (error) {
      show([]);
      next(undefined);
      report(feedback(error));
    } finally {
      wait(false);
    }
  }

  return <>
    <button disabled={busy} onClick={() => load()}>
      Refresh audit history
    </button>
    <p role="status">{busy ? 'Loading…' : message}</p>
    {entries.map(entry => <article key={entry.id}>
      <strong>{entry.action}</strong>
      <p>
        {entry.occurredAt} · {entry.resourceId}
      </p>
      Actor {entry.actorId}
      <p>{entry.reason}</p>
    </article>)}
    {cursor && <button disabled={busy} onClick={() => load(cursor)}>
      More
    </button>}
  </>;
}
