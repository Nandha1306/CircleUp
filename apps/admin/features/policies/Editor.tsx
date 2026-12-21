import { useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';

type View = {scope:{type:string; id?:string}; version:string; values:Record<string,number|boolean>};
type Domain = 'identity'|'groups'|'media'|'location';

// Keep a separate draft per owner. Changing the scope invalidates its version.
export function Editor({domain}:{domain:Domain}) {
  const [scope, change] = useState('global');
  const [id, identify] = useState('');
  const [view, show] = useState<View>();
  const [busy, wait] = useState(false);
  const [message, report] = useState('');
  const path = '/admin/policies/' + domain;

  function reset() {
    show(undefined); report('');
  }

  async function request() {
    wait(true); report('');
    try {
      const query = new URLSearchParams({scopeType:scope});
      if (scope !== 'global') query.set('scopeId',id);
      const result = await api<View>(path + '?' + query);
      // A mock or misrouted response for another scope must never become an editable draft.
      if (result.scope.type !== scope || result.scope.id !== (scope === 'global' ? undefined : id)
        || !result.version || !result.values) {
        reset(); report('Response does not match this scope.'); return;
      }
      show(result);
      report('Policy loaded.');
    } catch (error) {
      if (error instanceof HttpError && [401,403].includes(error.status)) reset();
      report(feedback(error));
    } finally { wait(false); }
  }

  return <>
    <form onSubmit={e => {e.preventDefault(); void request();}}>
      <label>Scope<select disabled={busy} value={scope} onChange={e => {
        reset(); identify(''); change(e.target.value);
      }}>{['global','region','organization'].map(s => <option key={s}>{s}</option>)}</select></label>
      {scope !== 'global' && <label>{scope === 'region' ? 'Region code' : 'Organization UUID'}
        <input required disabled={busy} pattern={scope === 'region' ? '[A-Z]{2}' :
          '[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'}
          value={id} onChange={e => {reset(); identify(e.target.value);}}/></label>}
      <button disabled={busy}>{view ? 'Reload' : 'Load policy'}</button>
    </form>
    {view && <>
      <strong>Version {view.version}</strong>
      {Object.entries(view.values).map(([name,value]) =>
        <p key={name}>{name} {String(value)}</p>)}
    </>}
    <p role="status">{busy ? 'Working…' : message}</p>
  </>;
}
