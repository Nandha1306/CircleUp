export type InboxItem = {
  id: string;
  kind: string;
  title: string;
  read: boolean;
  createdAt: string;
  groupId?: string;
};

export type InboxFilter = 'all' | 'read' | 'unread';

export function mergeInbox(previous: InboxItem[], incoming: InboxItem[]): InboxItem[] {
  const merged = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) {
    const prior = merged.get(item.id);
    merged.set(item.id, prior?.read ? { ...item, read: true } : item);
  }
  return [...merged.values()];
}

export function filterInbox(items: InboxItem[], filter: InboxFilter): InboxItem[] {
  if (filter === 'read') return items.filter(item => item.read);
  if (filter === 'unread') return items.filter(item => !item.read);
  return items;
}
