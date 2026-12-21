import { useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';

type View = {scope:{type:string; id?:string}; version:string; values:Record<string,number|boolean>};
type Domain = 'identity'|'groups'|'media'|'location';

// Keep a separate draft per owner. Changing the scope invalidates its version.
export function Editor({domain}:{domain:Domain}) {
  const [scope, change] = useState('global');
  const [id, identify] = useState('');
  const [view, show] = useState<View>();
  const [reason, explain] = useState('');
  const [busy, wait] = useState(false);
  const [blocked, block] = useState(false);
  const [message, report] = useState('');
  const path = '/admin/policies/' + domain;

  function reset() {
    show(undefined); explain(''); report('');
  }

  async function request(save:boolean) {
    wait(true); report('');
    try {
      const query = new URLSearchParams({scopeType:scope});
      if (scope !== 'global') query.set('scopeId',id);
      const result = save && view
        ? await api<View>(path,'PUT',{scope:view.scope,expectedVersion:view.version,
            values:view.values,reason:reason.trim()}, crypto.randomUUID())
        : await api<View>(path + '?' + query);
      // A mock or misrouted response for another scope must never become an editable draft.
      if (result.scope.type !== scope || result.scope.id !== (scope === 'global' ? undefined : id)
        || !result.version || !result.values) {
        reset(); report('Response does not match this scope.'); return;
      }
      show(result); block(false); explain('');
      report(save ? 'Save acknowledged. Review the returned values.' : 'Policy loaded.');
    } catch (error) {
      if (error instanceof HttpError && [401,403].includes(error.status)) reset();
      if (save) block(true);
      report(feedback(error) + (save ? ' Reload before saving again.' : ''));
    } finally { wait(false); }
  }

  return <>
    <form onSubmit={e => {e.preventDefault(); void request(false);}}>
      <label>Scope<select disabled={busy} value={scope} onChange={e => {
        reset(); identify(''); change(e.target.value);
      }}>{['global','region','organization'].map(s => <option key={s}>{s}</option>)}</select></label>
      {scope !== 'global' && <label>{scope === 'region' ? 'Region code' : 'Organization UUID'}
        <input required disabled={busy} pattern={scope === 'region' ? '[A-Z]{2}' :
          '[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'}
          value={id} onChange={e => {reset(); identify(e.target.value);}}/></label>}
      <button disabled={busy}>{view ? 'Reload and discard edits' : 'Load policy'}</button>
    </form>
    {view && <form key={view.version} onSubmit={e => {e.preventDefault(); void request(true);}}>
      <strong>Version {view.version}</strong>
      <fieldset disabled={busy || blocked}>
        {Object.entries(view.values).map(([name,value]) => <label key={name}>
          {name.replace(/([A-Z])/g,' $1')}
          <input {...(typeof value === 'boolean' ? {type:'checkbox',checked:value} :
            {type:'number',required:true,min:1,step:1,value:Number.isNaN(value) ? '' : value})}
            onChange={e => show({...view,values:{...view.values,
              [name]:typeof value === 'boolean' ? e.target.checked : e.target.valueAsNumber}})}/>
        </label>)}
        <label>Reason for change<input required maxLength={400} value={reason}
          onChange={e => explain(e.target.value)}/></label>
        <button disabled={!reason.trim()}>Save policy</button>
      </fieldset>
    </form>}
    <p role="status">{busy ? 'Working…' : message}</p>
  </>;
}

type Entry = {id:string; occurredAt:string; action:string; resourceId:string; actorId:string; reason?:string};

// Audit is a shared, paginated feed. Only display evidence actually returned by the owner.
export function Audit() {
  const [entries, show] = useState<Entry[]>([]);
  const [cursor, next] = useState<string>();
  const [message, report] = useState('');
  const [busy, wait] = useState(false);
  async function load(after?:string) {
    wait(true);
    try {
      const page = await api<{items:Entry[];nextCursor?:string}>('/admin/audit' +
        (after ? '?cursor=' + encodeURIComponent(after) : ''));
      show(after ? entries.concat(page.items) : page.items);
      next(page.nextCursor); report(page.items.length ? '' : 'No entries returned.');
    } catch (error) { show([]); next(undefined); report(feedback(error)); }
    finally { wait(false); }
  }
  return <>
    <button disabled={busy} onClick={() => load()}>Load audit history</button>
    <p role="status">{busy ? 'Loading…' : message}</p>
    {entries.map(entry => <article key={entry.id}><strong>{entry.action}</strong>
      <p>{entry.occurredAt} · {entry.resourceId}</p>Actor {entry.actorId}<p>{entry.reason}</p></article>)}
    {cursor && <button disabled={busy} onClick={() => load(cursor)}>More</button>}
  </>;
}
