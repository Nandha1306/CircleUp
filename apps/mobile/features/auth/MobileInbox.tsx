import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  filterInbox,
  markAllRead,
  mergeInbox,
  type InboxFilter,
  type InboxItem,
} from '../../../../packages/notifications/inbox';
import { createMobileApi } from './api';
import type { LoginController } from './controller';
import { StateView } from '../shell/phoneUi';

type Props = {
  controller: LoginController;
  baseUrl: string;
  close: () => void;
  openSettings: () => void;
  openPoll?: (target: { groupId: string; pollId: string }) => void;
};

/** The mobile notifications screen: load, filter and mark as read. */
export function MobileInbox({ controller, baseUrl, close, openSettings, openPoll }: Props) {
  const api = useMemo(() => createMobileApi(baseUrl), [baseUrl]);
  const [rows, setRows] = useState<InboxItem[]>();
  const [cursor, setCursor] = useState<string>();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const operation = useRef<symbol | undefined>(undefined);
  const epoch = controller.sessionEpoch;
  const previousEpoch = useRef(epoch);
  const activeController = useRef(controller);
  activeController.current = controller;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!mounted.current || controller.sessionEpoch !== epoch) return;
    const changedSession = previousEpoch.current !== epoch;
    if (changedSession) {
      previousEpoch.current = epoch;
      operation.current = undefined;
      setRows(undefined);
      setCursor(undefined);
      setError('');
      setBusy(false);
    }
    if (!changedSession && rows !== undefined) return;
    void load();
  }, [controller, epoch]);

  /** Load the first page, or the next one after the cursor. */
  async function load(after?: string) {
    if (!mounted.current || activeController.current !== controller || controller.sessionEpoch !== epoch) return;
    if (operation.current) return;
    const marker = Symbol('mobile-inbox-read');
    const current = () => mounted.current && activeController.current === controller &&
      controller.sessionEpoch === epoch && operation.current === marker;
    operation.current = marker;
    setBusy(true);
    setError('');

    try {
      if (!current()) return;
      const token = await controller.accessToken();
      if (!current()) return;
      const page = await api.notices(token, after);
      if (!current()) return;
      setRows(previous => mergeInbox(after ? previous ?? [] : [], page.items));
      setCursor(page.nextCursor);
    } catch {
      if (!current()) return;
      setError('Cannot load notifications. Check your connection and sign-in, then retry.');
    } finally {
      if (current()) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  /** Mark one notification as read. */
  async function markRead(item: InboxItem) {
    if (!mounted.current || activeController.current !== controller || controller.sessionEpoch !== epoch) return;
    if (operation.current) return;
    const marker = Symbol('mobile-inbox-write');
    const current = () => mounted.current && activeController.current === controller &&
      controller.sessionEpoch === epoch && operation.current === marker;
    operation.current = marker;
    setBusy(true);
    setError('');

    try {
      if (!current()) return;
      const token = await controller.accessToken();
      if (!current()) return;
      await api.markRead(token, item.id);
      if (!current()) return;
      setRows(previous => (previous ?? []).map(row => row.id === item.id ? { ...row, read: true } : row));
    } catch {
      if (!current()) return;
      setError('Cannot update this notification. Check your connection and sign-in, then retry.');
    } finally {
      if (current()) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  /** Mark every loaded notification as read, one request at a time. */
  async function readAll() {
    if (!mounted.current || activeController.current !== controller || controller.sessionEpoch !== epoch) return;
    if (operation.current) return;
    const marker = Symbol('mobile-inbox-read-all');
    const current = () => mounted.current && activeController.current === controller &&
      controller.sessionEpoch === epoch && operation.current === marker;
    operation.current = marker;
    setBusy(true);
    setError('');

    try {
      await markAllRead(
        rows ?? [],
        async id => {
          if (!current()) throw new Error('Session changed');
          const token = await controller.accessToken();
          if (!current()) throw new Error('Session changed');
          await api.markRead(token, id);
          if (!current()) throw new Error('Session changed');
        },
        id => {
          if (current()) setRows(old => (old ?? []).map(row => row.id === id ? { ...row, read: true } : row));
        },
      );
    } catch {
      if (current()) setError('Cannot update these notifications. Check your connection, then retry.');
    } finally {
      if (current()) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  /** A button drawn in this screen's style. */
  function action(label: string, press: () => void, selected = false) {
    return <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy, selected }}
      disabled={busy}
      onPress={press}
      style={{ padding: 14, backgroundColor: selected ? '#51402b' : '#17192f', borderRadius: 14 }}
    >
      <Text style={{ color: '#f7f8fb', fontWeight: '600' }}>
        {label}
        {selected ? ' (selected)' : ''}
      </Text>
    </Pressable>;
  }

  const visible = filterInbox(rows ?? [], filter);
  const unreadCount = rows?.filter(item => !item.read).length ?? 0;

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={{ fontSize: 26, fontWeight: '700' }}>
      Notifications
    </Text>
    {action('Back to my circles', close)}
    {action('Notification settings', openSettings)}
    {action(rows ? 'Refresh inbox' : 'Load inbox', () => void load())}
    {unreadCount > 0 && action('Mark all as read', () => void readAll())}
    {rows && <View style={{ gap: 8 }}>
      {(['all', 'read', 'unread'] as const).map(value => <React.Fragment key={value}>
        {action(
          value === 'all'
            ? 'All notifications'
            : value === 'read'
              ? 'Read notifications'
              : 'Unread notifications',
          () => setFilter(value),
          filter === value,
        )}
      </React.Fragment>)}
    </View>}
    <Text accessibilityLiveRegion="polite" accessibilityRole={error ? 'alert' : undefined}>
      {busy
        ? 'Updating inbox'
        : error || (rows ? `${unreadCount} unread on loaded pages` : 'Load your recent updates.')}
    </Text>
    {!rows && busy && <StateView state="loading" />}
    {!rows && !busy && error !== '' && <StateView state="error" onAction={() => void load()} />}
    {rows && rows.length === 0 && <StateView
      state="empty"
      title="You’re all caught up"
      text="New messages, payments and requests show up here."
    />}
    {rows && rows.length > 0 && visible.length === 0 && <Text>
      {`No ${filter} notifications on loaded pages.`}
    </Text>}
    {visible.map(item => <View key={item.id} style={{ backgroundColor: '#f7f8fb', padding: 16, borderRadius: 18, gap: 10 }}>
      <Text>{item.read ? 'Read' : 'Unread'}</Text>
      <Text style={{ fontSize: 18, fontWeight: '600' }}>{item.title}</Text>
      <Text>{new Date(item.createdAt).toLocaleString()}</Text>
      {!item.read && action(`Mark ${item.title} as read`, () => void markRead(item))}
      {item.groupId && item.pollId && openPoll
        ? action('Open poll', () => openPoll({ groupId: item.groupId!, pollId: item.pollId! }))
        : item.groupId && action('Open my circles', close)}
    </View>)}
    {cursor && action('Load more notifications', () => void load(cursor))}
  </View>;
}
