import { useEffect, useMemo, useRef, useState } from 'react';
import type { Poll } from '../polls-ui/model';
import type { PollProps } from '../polls-ui/usePolls';
import { createEventApi, type EventItem } from './api';
import { winnerDraft, winnerInput, type WinnerDraft } from './winner';

function statusOf(error: unknown) {
  return typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
}

// Mount one instance per poll and session. Opening the form performs no write.
export function useWinnerEvent(props: PollProps, poll: Poll, makeKey: () => string) {
  const { groupId, origin, session } = props;
  const api = useMemo(() => createEventApi({ groupId, origin, session }), [groupId, origin, session]);
  const [draft, setDraft] = useState(() => winnerDraft(poll));
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<EventItem>();
  const [exists, setExists] = useState(false);
  const writing = useRef<AbortController | undefined>(undefined);
  const receipt = useRef<{ fingerprint: string; key: string } | undefined>(undefined);

  useEffect(() => () => {
    writing.current?.abort();
    writing.current = undefined;
    receipt.current = undefined;
  }, [api, poll.id]);

  function change(field: keyof WinnerDraft, value: string) {
    if (writing.current) return;
    receipt.current = undefined;
    setDraft(previous => ({ ...previous, [field]: value }));
    setError('');
  }

  async function submit() {
    if (writing.current || denied || created || exists) return;
    let input;
    try {
      input = winnerInput(draft, poll.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Check the event details.');
      return;
    }
    const fingerprint = JSON.stringify(input);
    if (receipt.current?.fingerprint !== fingerprint) receipt.current = { fingerprint, key: makeKey() };
    const controller = new AbortController();
    writing.current = controller;
    setBusy(true);
    setError('');
    try {
      const event = await api.create(input, receipt.current.key, controller.signal);
      if (controller.signal.aborted) return;
      if (!event?.id || event.details?.sourcePollId?.toLowerCase() !== poll.id.toLowerCase()) {
        throw new Error('Unexpected event response');
      }
      setCreated(event);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const status = statusOf(reason);
      const code = typeof reason === 'object' && reason !== null && 'code' in reason ? reason.code : undefined;
      if (code === 'FEATURE_DISABLED') {
        setError('New events are turned off right now.');
      } else if (status === 401 || status === 403) {
        setDenied(true);
        setDraft({ title: '', place: '', date: '', time: '', timeZone: '', reminder: '' });
        receipt.current = undefined;
        setError(status === 401 ? 'Your session has expired. Sign in again.' : 'You no longer have access to create events.');
      } else if (status === 409 && code === 'POLL_EVENT_EXISTS') {
        setExists(true);
        setError('An event already exists for this poll.');
      } else if (status === 409 && code === 'POLL_WINNER_REQUIRED') {
        setError('This poll does not have a final winner. Refresh the poll.');
      } else {
        setError('Could not create the event. Check your connection and try again.');
      }
    } finally {
      if (writing.current === controller) {
        writing.current = undefined;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  return { draft, change, submit, busy, denied, error, created, exists };
}
