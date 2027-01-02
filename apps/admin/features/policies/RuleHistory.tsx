import { useState } from 'react';
import { Editor, type Domain } from './Editor';

const domains: Domain[] = ['identity', 'groups', 'media', 'location', 'expenses', 'events', 'calls'];
const labels: Record<Domain, string> = { identity: 'Accounts', groups: 'Circles', media: 'Photos', location: 'Location', expenses: 'Money', events: 'Events', calls: 'Calls' };

/** Rule versions use the policy owner's history and restore endpoints. */
export function RuleHistory() {
  const [domain, choose] = useState<Domain>('identity');

  return <section className="admin-rule-history">
    <h2>Rule history</h2>
    <p>Choose a rule area and who it applies to, then review or restore its saved versions.</p>
    <label className="admin-scope">Rule area
      <select value={domain} onChange={event => choose(event.target.value as Domain)}>
        {domains.map(item => <option key={item} value={item}>{labels[item]}</option>)}
      </select>
    </label>
    <article>
      <Editor key={domain} domain={domain} />
    </article>
  </section>;
}
