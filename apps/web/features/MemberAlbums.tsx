import { useEffect, useMemo, useState } from 'react';
import { memberAccessToken, api, feedback } from '../../../packages/browser/api';
import { createMediaClient } from '../../../packages/media-client';
import { Album } from './Album';
import '../style.css';

type Group = { id: string; name: string };
type GroupPage = { items: Group[]; nextCursor?: string };

export function MemberAlbums() {
  const client = useMemo(() => {
    const origin = window.location.origin;
    return createMediaClient('/v1', memberAccessToken, fetch, undefined, {
      platform: 'web', origin,
      socketUrl: origin.replace(/^http/, 'ws') + '/v1/realtime/socket',
    });
  }, []);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selected, select] = useState('');
  const [next, setNext] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');

  useEffect(() => {
    let active = true;
    void api<GroupPage>('/groups').then(page => {
      if (!active) return;
      setGroups(page.items);
      setNext(page.nextCursor);
    }).catch(error => { if (active) report(feedback(error)); });
    return () => { active = false; };
  }, []);

  async function more() {
    if (!next || busy) return;
    setBusy(true);
    try {
      const page = await api<GroupPage>('/groups?cursor=' + encodeURIComponent(next));
      setGroups(current => [...new Map([...current, ...page.items].map(group => [group.id, group])).values()]);
      setNext(page.nextCursor);
      report('');
    } catch (error) {
      report(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="media-albums">
    <label>Choose group
      <select value={selected} onChange={event => select(event.target.value)}>
        <option value="">Select a group</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>
    </label>
    {next && <button disabled={busy} onClick={() => void more()}>More groups</button>}
    {error && <p role="alert">{error}</p>}
    {selected && <Album key={selected} client={client} group={selected}/>}
  </div>;
}
