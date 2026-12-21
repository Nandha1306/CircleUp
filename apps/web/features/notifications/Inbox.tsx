import { useState } from 'react';
import { api, feedback } from '../../../../packages/browser/api';

type Item = {id:string; title:string; read:boolean; createdAt:string};

export function Inbox() {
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
        update(after ? [...(items ?? []), ...page.items] : page.items);
        next(page.nextCursor);
      }
    } catch (error) { report(feedback(error)); }
    finally { wait(false); }
  }
  return <>
    <button disabled={busy} onClick={() => load()}>Load inbox</button>
    <p role="status">{busy ? 'Loading…' : message || (items?.length === 0 && 'No notifications yet.')}</p>
    {items?.map(item => <article key={item.id}>
      <h2>{item.title}</h2><p>{new Date(item.createdAt).toLocaleString()}</p>
      {item.read ? 'Read' : <button disabled={busy} onClick={() => load(item.id)}>Mark read</button>}
    </article>)}
    {cursor && <button disabled={busy} onClick={() => load(undefined,cursor)}>More</button>}
  </>;
}
