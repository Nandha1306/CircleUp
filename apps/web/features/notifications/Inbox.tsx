import { WorkspaceNavigation } from '../../../../packages/browser/Workspace';
import { Preferences } from './Preferences';
import { useContext, useState } from 'react';
import { api, feedback } from '../../../../packages/browser/api';

type Item = {groupId?:string; id:string; title:string; read:boolean; createdAt:string};

export function Inbox() {
  const navigate = useContext(WorkspaceNavigation);
  const [onlyUnread, filter] = useState(false);
  const [items, update] = useState<Item[]>();
  const [cursor, next] = useState<string>();
  const [busy, wait] = useState(false);
  const [message, report] = useState('');

  // Serialize page and read operations so late responses cannot undo a read.
  async function load(id?: string, after?: string) {
    wait(true); report('');
    try {
      if (id) {
        await api('/notifications/' + encodeURIComponent(id) + '/read','PUT');
        update(items?.map(item => item.id === id ? {...item, read:true} : item));
      } else {
        const page = await api<{items:Item[]; nextCursor?:string}>('/notifications' +
          (after ? '?cursor=' + encodeURIComponent(after) : ''));
        const merged = new Map((after ? items ?? [] : []).map(item => [item.id, item]));
        for (const item of page.items) {
          const previous = merged.get(item.id);
          merged.set(item.id, previous?.read ? previous : item);
        }
        update([...merged.values()]);
        next(page.nextCursor);
      }
    } catch (error) { report(feedback(error)); }
    finally { wait(false); }
  }
  const unread = items?.filter(item => !item.read);
  const visible = onlyUnread ? unread : items;
  return <div className="ni-layout">
    <div aria-busy={busy}>
      <div className="member-hero">
        <h2 aria-live="polite">{items ? unread?.length + (cursor ? ' unread on loaded pages' : ' unread') : 'Your inbox'}</h2>
        <p>{items ? items.length + ' loaded' : 'Catch up on updates from your circles.'}</p>
      </div>
      <button disabled={busy} onClick={() => load()}>{items ? 'Refresh inbox' : 'Load inbox'}</button>
      {items && <button aria-pressed={onlyUnread} onClick={() => filter(!onlyUnread)}>Unread only</button>}
      <p role="status">{busy ? 'Updating inbox...' : message || (visible?.length === 0 &&
        (items?.length ? 'No unread notifications on loaded pages.' : 'No notifications yet.'))}</p>
      {visible?.map(item => <article key={item.id}>
        <span className="ni-state">{item.read ? 'Read' : 'Unread'}</span>
        <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
        <h2>{item.title}</h2>
        {!item.read && <button disabled={busy} onClick={() => load(item.id)}>Mark read</button>}
        {item.groupId && navigate && <button onClick={() => navigate('Groups')}>Open my circles</button>}
      </article>)}
      {cursor && <button disabled={busy} onClick={() => load(undefined,cursor)}>More</button>}
    </div>
    <Preferences />
  </div>;
}
