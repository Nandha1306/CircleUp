import { WorkspaceNavigation } from '../../../../packages/browser/Workspace';
import { Preferences } from './Preferences';
import { useContext, useState } from 'react';
import { api, feedback } from '../../../../packages/browser/api';

import {
  filterInbox,
  markAllRead,
  mergeInbox,
  type InboxFilter,
  type InboxItem,
} from '../../../../packages/notifications/inbox';

/** Notification inbox with all/unread/read filters, plus delivery preferences beside it. */
export function Inbox({ changed }: { changed?: () => void }) {
  const navigate = useContext(WorkspaceNavigation);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [items, update] = useState<InboxItem[]>();
  const [cursor, next] = useState<string>();
  const [busy, wait] = useState(false);
  const [message, report] = useState('');

  // Serialize page and read operations so late responses cannot undo a read.
  async function load(id?: string, after?: string) {
    wait(true);
    report('');

    try {
      if (id) {
        await api('/notifications/' + encodeURIComponent(id) + '/read', 'PUT');
        update(items?.map(item => item.id === id ? { ...item, read: true } : item));
        changed?.();
      } else {
        const page = await api<{ items: InboxItem[]; nextCursor?: string }>(
          '/notifications' + (after ? '?cursor=' + encodeURIComponent(after) : ''),
        );

        update(mergeInbox(after ? items ?? [] : [], page.items));
        next(page.nextCursor);
        changed?.();
      }
    } catch (error) {
      report(feedback(error));
    } finally {
      wait(false);
    }
  }

  /** Mark every loaded notification as read, one request at a time. */
  async function readAll() {
    wait(true);
    report('');

    try {
      await markAllRead(
        items ?? [],
        id => api('/notifications/' + encodeURIComponent(id) + '/read', 'PUT'),
        id => update(old => old?.map(item => item.id === id ? { ...item, read: true } : item)),
      );
    } catch (error) {
      report(feedback(error));
    } finally {
      changed?.();
      wait(false);
    }
  }

  const unread = filterInbox(items ?? [], 'unread');
  const visible = filterInbox(items ?? [], filter);

  return <div className="ni-layout">
    <div aria-busy={busy}>
      <div className="member-hero">
        <h2 aria-live="polite">
          {items ? unread.length + (cursor ? ' unread on loaded pages' : ' unread') : 'Your inbox'}
        </h2>
        <p>{items ? items.length + ' loaded' : 'Catch up on updates from your circles.'}</p>
      </div>
      <button disabled={busy} onClick={() => load()}>
        {items ? 'Refresh inbox' : 'Load inbox'}
      </button>
      {unread.length > 0 && <button disabled={busy} onClick={() => void readAll()}>
        Mark all as read
      </button>}
      {items && <div role="group" aria-label="Filter notifications">
        {(['all', 'unread', 'read'] as const).map(option => <button
          key={option}
          aria-pressed={filter === option}
          onClick={() => setFilter(filter === option ? 'all' : option)}
        >
          {{ all: 'All', unread: 'Unread only', read: 'Read only' }[option]}
        </button>)}
      </div>}
      <p role="status">
        {busy
          ? 'Updating inbox...'
          : message ||
            (items &&
              !visible.length &&
              (items.length ? `No ${filter} notifications on loaded pages.` : 'No notifications yet.'))}
      </p>
      {visible.map(item => <article key={item.id} aria-label={item.title}>
        <span className="ni-state">{item.read ? 'Read' : 'Unread'}</span>
        <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
        <h2>{item.title}</h2>
        {!item.read && <button disabled={busy} onClick={() => load(item.id)}>
          Mark read
        </button>}
        {item.groupId && item.pollId && navigate ? <button
          onClick={() => navigate('Groups', { groupId: item.groupId!, pollId: item.pollId! })}
        >
          Open poll
        </button> : item.groupId && navigate ? <button onClick={() => navigate('Groups')}>
          Open my circles
        </button> : null}
      </article>)}
      {cursor && <button disabled={busy} onClick={() => load(undefined, cursor)}>
        More
      </button>}
    </div>
    <Preferences />
  </div>;
}
