import type { ChatPage } from './api';

/** Read the newest page and the ones before it, up to `count` pages, as one page. */
export async function readPages(list: (cursor?: string) => Promise<ChatPage>, count: number) {
  const newest = await list();
  const items = [...newest.items];
  let nextCursor = newest.nextCursor;
  let pages = 1;

  while (pages < count && nextCursor) {
    const older = await list(nextCursor);
    items.push(...older.items);
    nextCursor = older.nextCursor;
    pages++;
  }

  return { ...newest, items, nextCursor, pages };
}

/**
 * Run `work` once at a time. Calls made while it runs share one more run after it,
 * and resolve when that run ends. `work` handles its own failures.
 */
export function oneAtATime(work: () => Promise<void>) {
  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  function request(): Promise<void> {
    if (!current) {
      current = work().finally(() => {
        current = undefined;
      });
      return current;
    }

    next ??= current.then(() => {
      next = undefined;
      return request();
    });
    return next;
  }

  return request;
}
