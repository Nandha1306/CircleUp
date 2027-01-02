import { WorkspaceNavigation, WorkspacePageVisible } from '../../../../packages/browser/Workspace';
import { Preferences } from './Preferences';
import { useContext, useEffect, useRef, useState } from 'react';
import { api, feedback, onSessionEnd } from '../../../../packages/browser/api';

import {
  filterInbox,
  markAllRead,
  mergeInbox,
  type InboxFilter,
  type InboxItem,
} from '../../../../packages/notifications/inbox';

/** Notification inbox with all/unread/read filters, plus delivery preferences beside it. */
export function Inbox({ changed, sessionKey = '' }: { changed?: () => void; sessionKey?: string }) {
  const navigate = useContext(WorkspaceNavigation);
  const visible = useContext(WorkspacePageVisible);
  const [settings, setSettings] = useState(false);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [items, update] = useState<InboxItem[]>();
  const [cursor, next] = useState<string>();
  const [busy, wait] = useState(false);
  const [message, report] = useState('');
  const operation = useRef<symbol | undefined>(undefined);
  const refreshQueued = useRef(false);
  const mounted = useRef(false);
  const currentSessionKey = useRef(sessionKey);
  const lastSessionKey = useRef(sessionKey);
  const generation = useRef(0);
  const activeSession = useRef(true);
  const currentVisibility = useRef(visible);
  if (currentSessionKey.current !== sessionKey) {
    currentSessionKey.current = sessionKey;
    activeSession.current = true;
  }
  currentVisibility.current = visible;

  useEffect(() => {
    mounted.current = true;
    const release = onSessionEnd(() => {
      generation.current++;
      activeSession.current = false;
      operation.current = undefined;
      refreshQueued.current = false;
      update(undefined);
      next(undefined);
      report('');
      wait(false);
    });

    return () => {
      mounted.current = false;
      generation.current++;
      release();
    };
  }, []);

  useEffect(() => {
    if (lastSessionKey.current === sessionKey) return;
    lastSessionKey.current = sessionKey;
    generation.current++;
    operation.current = undefined;
    refreshQueued.current = false;
    update(undefined);
    next(undefined);
    report('');
    wait(false);
  }, [sessionKey]);

  function current(marker: symbol, epoch: number, key: string) {
    return mounted.current && operation.current === marker && generation.current === epoch &&
      currentSessionKey.current === key;
  }

  // Serialize page and read operations so late responses cannot undo a read.
  async function load(id?: string, after?: string) {
    const epoch = generation.current;
    const key = sessionKey;
    if (!mounted.current || !activeSession.current || key !== currentSessionKey.current) return;
    if (operation.current) {
      if (currentVisibility.current) refreshQueued.current = true;
      return;
    }

    const marker = Symbol('inbox-read');
    operation.current = marker;
    wait(true);
    report('');

    try {
      if (id) {
        await api('/notifications/' + encodeURIComponent(id) + '/read', 'PUT');
        if (!current(marker, epoch, key)) return;
        update(items?.map(item => item.id === id ? { ...item, read: true } : item));
        changed?.();
      } else {
        const page = await api<{ items: InboxItem[]; nextCursor?: string }>(
          '/notifications' + (after ? '?cursor=' + encodeURIComponent(after) : ''),
        );
        if (!current(marker, epoch, key)) return;

        update(mergeInbox(after ? items ?? [] : [], page.items));
        next(page.nextCursor);
        changed?.();
      }
    } catch (error) {
      if (current(marker, epoch, key)) report(feedback(error));
    } finally {
      if (current(marker, epoch, key)) {
        operation.current = undefined;
        wait(false);
        if (refreshQueued.current && currentVisibility.current) {
          refreshQueued.current = false;
          void load();
        }
      }
    }
  }

  /** Mark every loaded notification as read, one request at a time. */
  async function readAll() {
    const epoch = generation.current;
    const key = sessionKey;
    if (!mounted.current || !activeSession.current || key !== currentSessionKey.current) return;
    if (operation.current) return;
    const marker = Symbol('inbox-read-all');
    operation.current = marker;
    wait(true);
    report('');

    try {
      await markAllRead(
        items ?? [],
        async id => {
          if (!current(marker, epoch, key)) throw new Error('Session changed');
          await api('/notifications/' + encodeURIComponent(id) + '/read', 'PUT');
          if (!current(marker, epoch, key)) throw new Error('Session changed');
        },
        id => {
          if (current(marker, epoch, key)) {
            update(old => old?.map(item => item.id === id ? { ...item, read: true } : item));
          }
        },
      );
    } catch (error) {
      if (current(marker, epoch, key)) report(feedback(error));
    } finally {
      if (current(marker, epoch, key)) {
        changed?.();
        operation.current = undefined;
        wait(false);
        if (refreshQueued.current && currentVisibility.current) {
          refreshQueued.current = false;
          void load();
        }
      }
    }
  }

  useEffect(() => {
    if (visible) void load();
  }, [visible, sessionKey]);

  const unread = filterInbox(items ?? [], 'unread');
  const visibleItems = filterInbox(items ?? [], filter);

  return <>
    <nav className="notification-tabs" aria-label="Notification sections">
      <button type="button" aria-pressed={!settings} onClick={() => setSettings(false)}>Notifications</button>
      <button type="button" aria-pressed={settings} onClick={() => setSettings(true)}>Settings</button>
    </nav>
    <div className="ni-layout">
    <div aria-busy={busy} hidden={settings}>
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
              !visibleItems.length &&
              (items.length ? `No ${filter} notifications on loaded pages.` : 'No notifications yet.'))}
      </p>
      {visibleItems.map(item => <article key={item.id} aria-label={item.title}>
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
        </button> : item.groupId && item.kind === 'chat.message' && navigate ? <button
          onClick={() => {
            if (!item.read) void load(item.id);
            navigate('Groups', { groupId: item.groupId! });
          }}
        >
          Open chat
        </button> : item.groupId && navigate ? <button onClick={() => navigate('Groups')}>
          Open my circles
        </button> : null}
      </article>)}
      {cursor && <button disabled={busy} onClick={() => load(undefined, cursor)}>
        More
      </button>}
    </div>
    <div hidden={!settings}><Preferences /></div>
  </div></>;
}
