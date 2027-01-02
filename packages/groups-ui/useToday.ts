import { useEffect, useMemo, useRef, useState } from 'react';
import { createEventApi, type Choice, type EventItem } from '../events-ui/api';
import { createChatApi, type ChatMessage } from '../chat-ui/api';
import { createExpenseApi } from '../expenses-ui/api';
import type { Balances } from '../expenses-ui/model';
import type { MemberSessionAccess } from '../member-ui/session';
import type { FeatureVisibility } from './feature-availability';

/** Live Today data shared by the browser and native layouts. */
export function useToday({ groupId, session, availability, eventsOrigin = '', expensesOrigin = '', chatOrigin }: {
  groupId: string;
  session: MemberSessionAccess;
  availability: FeatureVisibility;
  eventsOrigin?: string;
  expensesOrigin?: string;
  /** Supplying an origin enables a read-only recent-chat preview. */
  chatOrigin?: string;
}) {
  const events = useMemo(() => createEventApi({ origin: eventsOrigin, groupId, session }), [eventsOrigin, groupId, session]);
  const expenses = useMemo(() => createExpenseApi({ origin: expensesOrigin, groupId, session }), [expensesOrigin, groupId, session]);
  const [upcoming, setUpcoming] = useState<EventItem[]>([]);
  const [balances, setBalances] = useState<Balances>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const [chatPreview, setChatPreview] = useState<{ groupId: string; actor?: string; messages: ChatMessage[] }>();
  const [chatError, setChatError] = useState('');
  const actor = session.identity ? session.identity.userId + '/' + session.identity.sessionId : undefined;
  const chatLoading = chatOrigin !== undefined && availability.chat && !chatError && (!chatPreview || chatPreview.groupId !== groupId || chatPreview.actor !== actor);
  const recentChat = chatPreview?.groupId === groupId && chatPreview.actor === actor ? chatPreview.messages : [];

  useEffect(() => {
    const controller = new AbortController();
    setChatPreview(undefined);
    setChatError('');
    if (chatOrigin !== undefined && availability.chat) {
      // Reading a preview never marks a message as read or sends typing presence.
      const chat = createChatApi({ origin: chatOrigin, groupId, session });
      void chat.list(controller.signal).then(page => {
        if (!controller.signal.aborted) setChatPreview({ groupId, actor, messages: page.items.slice(0, 3).reverse() });
      }).catch(() => {
        if (!controller.signal.aborted) setChatError('Recent chat could not load. Open Chat to retry.');
      });
    }
    return () => controller.abort();
  }, [chatOrigin, groupId, session, actor, availability.chat, attempt]);

  const current = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    setUpcoming([]);
    setBalances(undefined);
    setError('');
    setMessage('');
    setBusy(false);
    setLoading(true);

    const tasks: Promise<unknown>[] = [];
    if (availability.events) tasks.push(events.list(undefined, controller.signal, 20).then(page => {
      if (!controller.signal.aborted) setUpcoming(page.items
        .filter(event => !event.cancelledAt && Date.parse(event.details.startsAt) > Date.now())
        .sort((a, b) => Date.parse(a.details.startsAt) - Date.parse(b.details.startsAt)));
    }));
    if (availability.expenses) tasks.push(expenses.balances(controller.signal).then(value => {
      if (!controller.signal.aborted) setBalances(value);
    }));

    void Promise.allSettled(tasks).then(results => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (results.some(result => result.status === 'rejected')) setError('Some of Today could not load. Try again.');
    });
    return () => controller.abort();
  }, [events, expenses, availability.events, availability.expenses, attempt]);

  async function answer(choice: Choice) {
    const next = upcoming[0];
    const controller = current.current;
    if (!next || !controller || controller.signal.aborted || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const saved = await events.answer(next.id, choice, controller.signal);
      // An old circle's response must never replace the newly selected circle.
      if (controller.signal.aborted) return;
      setUpcoming(items => items.map(item => item.id === saved.id ? saved : item));
      setMessage('Answer saved.');
    } catch {
      if (!controller.signal.aborted) setMessage('Your answer was not saved. Try again.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return { upcoming, balances, recentChat, chatError, chatLoading, loading, error, message, busy, answer, reload: () => retry(value => value + 1) };
}
