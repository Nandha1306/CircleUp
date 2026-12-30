/** One notification shown in the inbox. */
export type InboxItem = {
  id: string;
  kind: string;
  title: string;
  read: boolean;
  createdAt: string;
  groupId?: string;
  pollId?: string;
};

export type InboxFilter = 'all' | 'read' | 'unread';

/** Join two pages by id; a notification already marked read here stays read. */
export function mergeInbox(previous: InboxItem[], incoming: InboxItem[]): InboxItem[] {
  const merged = new Map(previous.map(item => [item.id, item]));

  for (const item of incoming) {
    const prior = merged.get(item.id);
    merged.set(item.id, prior?.read ? { ...item, read: true } : item);
  }

  return [...merged.values()];
}

/** Keep only the notifications the chosen filter asks for. */
export function filterInbox(items: InboxItem[], filter: InboxFilter): InboxItem[] {
  if (filter === 'read') return items.filter(item => item.read);
  if (filter === 'unread') return items.filter(item => !item.read);
  return items;
}

/** Mark every loaded unread notification through the single-item route, keeping what succeeded. */
export async function markAllRead(
  items: InboxItem[],
  mark: (id: string) => Promise<unknown>,
  done: (id: string) => void,
): Promise<void> {
  for (const item of items) {
    if (item.read) continue;

    await mark(item.id);
    done(item.id);
  }
}
