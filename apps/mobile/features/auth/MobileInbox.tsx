import React, { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  filterInbox,
  mergeInbox,
  type InboxFilter,
  type InboxItem,
} from '../../../../packages/notifications/inbox';
import { createMobileApi } from './api';
import type { LoginController } from './controller';

type Props = { controller: LoginController; baseUrl: string; close: () => void };

/** The mobile notifications screen: load, filter and mark as read. */
export function MobileInbox({ controller, baseUrl, close }: Props) {
  const api = useMemo(() => createMobileApi(baseUrl), [baseUrl]);
  const [rows, setRows] = useState<InboxItem[]>();
  const [cursor, setCursor] = useState<string>();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** Load the first page, or the next one after the cursor. */
  async function load(after?: string) {
    setBusy(true);
    setError('');

    try {
      const token = await controller.accessToken();
      const page = await api.notices(token, after);
      setRows(previous => mergeInbox(after ? previous ?? [] : [], page.items));
      setCursor(page.nextCursor);
    } catch {
      setError('Cannot load notifications. Check your connection and sign-in, then retry.');
    } finally {
      setBusy(false);
    }
  }

  /** Mark one notification as read. */
  async function markRead(item: InboxItem) {
    setBusy(true);
    setError('');

    try {
      const token = await controller.accessToken();
      await api.markRead(token, item.id);
      setRows(previous => (previous ?? []).map(row => row.id === item.id ? { ...row, read: true } : row));
    } catch {
      setError('Cannot update this notification. Check your connection and sign-in, then retry.');
    } finally {
      setBusy(false);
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
      style={{ padding: 14, backgroundColor: selected ? '#51402b' : '#181818', borderRadius: 14 }}
    >
      <Text style={{ color: '#fffaf2', fontWeight: '600' }}>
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
    {action(rows ? 'Refresh inbox' : 'Load inbox', () => void load())}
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
    {rows && visible.length === 0 && <Text>
      {rows.length === 0 ? 'No notifications yet.' : `No ${filter} notifications on loaded pages.`}
    </Text>}
    {visible.map(item => <View key={item.id} style={{ backgroundColor: '#fffaf2', padding: 16, borderRadius: 18, gap: 10 }}>
      <Text>{item.read ? 'Read' : 'Unread'}</Text>
      <Text style={{ fontSize: 18, fontWeight: '600' }}>{item.title}</Text>
      <Text>{new Date(item.createdAt).toLocaleString()}</Text>
      {!item.read && action(`Mark ${item.title} as read`, () => void markRead(item))}
      {item.groupId && action('Open my circles', close)}
    </View>)}
    {cursor && action('Load more notifications', () => void load(cursor))}
  </View>;
}
