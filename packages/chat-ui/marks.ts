import { useEffect, useRef } from 'react';
import type { ChatMessage, ChatRead, createChatApi } from './api';

const TYPING_REPORT_EVERY = 5_000;
const TYPING_SHOWN_FOR = 8_000;

/** The line under the messages; empty when nobody is typing. */
export function typingText(names: string[]): string {
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;

  return 'Several people are typing…';
}

/** How many people have read up to or past my newest message; `items` is oldest first. */
export function seenBy(items: ChatMessage[], readBy: ChatRead[] | undefined, me?: string) {
  const mine = items.map(item => item.senderId).lastIndexOf(me ?? '');
  if (mine < 0) return;

  const readers = new Set(items.slice(mine).map(item => item.id));
  const count = (readBy ?? []).filter(read => readers.has(read.messageId)).length;

  return { messageId: items[mine].id, count };
}

/** Report typing and reading, and drop typing names that are no longer fresh. */
export function useChatMarks({ api, shown, draft, off, loaded, signal, forgetTyping }: {
  api: ReturnType<typeof createChatApi>;
  /** The reader can see the chat right now. */
  shown: boolean;
  draft: string;
  /** Chat is closed to this reader. */
  off: boolean;
  loaded?: { items: ChatMessage[]; typing?: string[] };
  signal(): AbortSignal;
  forgetTyping(): void;
}) {
  const reported = useRef<{ api: object; at: number } | undefined>(undefined);
  const marked = useRef<{ api: object; id: string } | undefined>(undefined);

  // Only a change of the text counts: an untouched draft is not typing.
  useEffect(() => {
    if (off || !draft.trim()) return;
    const last = reported.current;
    if (last?.api === api && Date.now() - last.at < TYPING_REPORT_EVERY) return;

    reported.current = { api, at: Date.now() };
    void api.typing(signal()).catch(() => {});
  }, [draft]);

  // Each read brings a new list, which starts its own countdown.
  useEffect(() => {
    if (!loaded?.typing?.length) return;
    const timer = setTimeout(forgetTyping, TYPING_SHOWN_FOR);

    return () => clearTimeout(timer);
  }, [api, loaded?.typing]);

  // Once per message. The next read of the chat tries a failed one again.
  useEffect(() => {
    const id = loaded?.items.at(-1)?.id;
    if (!shown || !id || (marked.current?.api === api && marked.current.id === id)) return;

    const mark = { api, id };
    marked.current = mark;
    void api.markRead(id, signal()).catch(() => {
      if (marked.current === mark) marked.current = undefined;
    });
  }, [api, shown, loaded]);
}
