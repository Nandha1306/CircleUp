import { useEffect, useMemo, useRef, useState } from 'react';
import { memberName, type NamedMember } from '../member-ui/names';
import type { MemberSessionAccess } from '../member-ui/session';
import { createChatApi, type ChatMessage, type ChatPage } from './api';
import { useChatPhoto } from './useChatPhoto';

/** What the web and mobile chat screens receive from the circle page. */
export type ChatProps = {
  origin: string;
  groupId: string;
  groupName: string;
  session: MemberSessionAccess;
  members: NamedMember[];
  /** A new number makes the chat read its newest page again. */
  version: number;
};

export const maxMessageLength = 2000;

type Loaded = { items: ChatMessage[]; cursor?: string };

/**
 * Put a fresh newest page over what is on screen, oldest first.
 * Older pages stay only when the new page still touches them; otherwise messages would be missing between.
 */
export function mergeNewest(previous: Loaded, page: ChatPage, authoritative = false): Loaded {
  const newest = [...page.items].reverse();
  // A chat.changed refresh cannot retain older, potentially moderated messages.
  if (authoritative) return { items: newest, cursor: page.nextCursor };
  const join = newest.length ? previous.items.findIndex(item => item.id === newest[0].id) : -1;

  // Legacy merge callers may keep overlapping pages; live refreshes use authoritative mode.
  return join > 0
    ? { items: [...previous.items.slice(0, join), ...newest], cursor: previous.cursor }
    : { items: newest, cursor: page.nextCursor };
}

/** A sentence for each refusal a member can meet. */
export function chatProblem(status?: number, code?: string): string {
  if (status === 403 && code === 'CHAT_DISABLED') return 'Chat is turned off by the current group policy.';
  if (status === 401) return 'Your session has expired. Sign in again.';
  if (status === 403) return 'Only the sender or the circle owner can delete this message.';
  if (status === 404) return 'You no longer have access to this chat.';
  if (status === 429) return 'You are sending messages too quickly. Wait a moment and try again.';

  return 'Could not reach the chat. Check your connection and try again.';
}

/** Chat of one circle: messages, older pages, the draft, sending and deleting. */
export function useChat({ origin, groupId, session, members, version }: ChatProps, makeKey: () => string) {
  const api = useMemo(() => createChatApi({ origin, groupId, session }), [origin, groupId, session]);
  const photo = useChatPhoto({ origin, groupId, session });
  const [loaded, setLoaded] = useState<Loaded>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [chatDisabled, setChatDisabled] = useState(false);
  const [confirming, confirm] = useState<string>();
  const [removeFailed, setRemoveFailed] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const closed = useRef(new AbortController());
  const acting = useRef(false);
  const pageGeneration = useRef(0);
  // The key stays with its text and photo until the send succeeds, so a retry cannot post it twice.
  const unsent = useRef<{ text: string; photoId?: string; key: string } | undefined>(undefined);

  /** Show a failure; losing access also takes the messages off the screen. */
  function failed(reason: unknown) {
    const { status, code } = (reason ?? {}) as { status?: number; code?: string };

    if (status === 403 && code === 'CHAT_DISABLED') {
      setChatDisabled(true);
      setLoaded(undefined);
      confirm(undefined);
      setError(chatProblem(status, code));
      return;
    }

    if (status === 401 || status === 404) {
      setDenied(true);
      setLoaded(undefined);
      setDraft('');
      photo.remove();
      confirm(undefined);
    }
    // 404 means the reader left or was removed; 401 is only an expired session.
    if (status === 404) setRemoved(true);

    setError(chatProblem(status, code));
  }

  useEffect(() => {
    closed.current = new AbortController();
    return () => closed.current.abort();
  }, [api]);

  // Read the newest page now and after every change; a newer change replaces an unfinished read.
  useEffect(() => {
    if (denied) return;
    pageGeneration.current++;
    const reading = new AbortController();

    void api.list(reading.signal).then(
      page => {
        if (reading.signal.aborted) return;
        setLoaded(previous => mergeNewest(previous ?? { items: [] }, page, true));
        setChatDisabled(false);
        setError('');
      },
      reason => {
        if (!reading.signal.aborted) failed(reason);
      },
    );

    return () => reading.abort();
  }, [api, version, attempt, denied]);

  /** Run one action at a time; two quick taps count once. */
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (acting.current || denied || chatDisabled) return;
    const { signal } = closed.current;

    acting.current = true;
    setBusy(true);
    setError('');

    try {
      await work(signal);
    } catch (reason) {
      if (!signal.aborted) failed(reason);
    } finally {
      acting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  /** Send the draft and the photo; both stay when sending fails. */
  function send() {
    const text = draft.trim();
    const { chosen } = photo;
    if (!text && !chosen) return;

    return run(async signal => {
      if (chosen && !await photo.prepare(chosen, signal)) return;
      const photoId = chosen?.id;

      if (unsent.current?.text !== text || unsent.current.photoId !== photoId) {
        unsent.current = { text, photoId, key: makeKey() };
      }
      const saved = await api.send(text, unsent.current.key, signal, photoId);

      unsent.current = undefined;
      if (signal.aborted) return;
      // Keep anything typed while the message was on its way.
      setDraft(current => current.trim() === text ? '' : current);
      if (chosen) photo.sent(chosen);
      setLoaded(previous => previous?.items.some(item => item.id === saved.id)
        ? previous
        : { ...previous, items: [...previous?.items ?? [], saved] });
    });
  }

  /** Open or close the delete question; a running delete keeps it open. */
  function setConfirming(id?: string) {
    if (acting.current) return;
    setRemoveFailed(false);
    confirm(id);
  }

  /** Delete the confirmed message. The question stays open until it worked, so it can be retried. */
  function remove(id: string) {
    return run(async signal => {
      setRemoveFailed(false);

      try {
        await api.remove(id, signal);
      } catch (reason) {
        const { status } = (reason ?? {}) as { status?: number };
        if (signal.aborted) return;
        // Refusals close the question; anything else is worth another try.
        if (status !== 401 && status !== 403 && status !== 404) return setRemoveFailed(true);
        confirm(undefined);
        throw reason;
      }

      if (signal.aborted) return;
      confirm(undefined);
      setLoaded(previous => previous && { ...previous, items: previous.items.filter(item => item.id !== id) });
    });
  }

  /** Put the page before the oldest loaded message on top. */
  function older() {
    const cursor = loaded?.cursor;
    const generation = pageGeneration.current;
    if (!cursor) return;

    return run(async signal => {
      const page = await api.list(signal, cursor);
      if (signal.aborted || generation !== pageGeneration.current) return;

      setLoaded(previous => {
        // A refresh replaced the pages meanwhile, so this older page no longer fits on top.
        if (previous?.cursor !== cursor) return previous;
        return { items: [...page.items].reverse().concat(previous.items), cursor: page.nextCursor };
      });
    });
  }

  const me = session.identity?.userId;
  const owner = members.some(member => member.userId === me && member.role === 'owner');

  return {
    messages: loaded?.items.map(message => ({
      ...message,
      mine: message.senderId === me,
      author: message.senderId === me ? 'You' : memberName(members, message.senderId),
      time: new Date(message.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
      canDelete: message.senderId === me || owner,
    })),
    hasOlder: Boolean(loaded?.cursor),
    draft,
    setDraft,
    photo,
    busy,
    error,
    denied,
    chatDisabled,
    removed,
    removeFailed,
    confirming,
    setConfirming,
    send,
    remove,
    older,
    retry: () => {
      if (!chatDisabled) setError('');
      setAttempt(value => value + 1);
    },
  };
}
