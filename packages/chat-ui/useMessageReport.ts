import { useEffect, useRef, useState } from 'react';
import { sendMemberReport } from '../groups-ui/report-client';
import type { ChatProps } from './useChat';

/** Shared web/phone report form; report keys remain stable after an uncertain response. */
export function useMessageReport({ origin, session, groupId }: ChatProps, makeKey: () => string) {
  const [target, setTarget] = useState<string>();
  const [reason, setReason] = useState('');
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef('');
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setTarget(undefined); setReason(''); say(''); setBusy(false); key.current = '';
    return () => { generation.current++; };
  }, [origin, session, groupId]);

  function choose(id?: string) {
    setTarget(id); setReason(''); say(''); key.current = '';
  }
  function edit(value: string) { setReason(value); key.current = ''; }
  async function send() {
    if (!target || busy || !reason.trim()) return;
    const current = generation.current;
    key.current ||= makeKey();
    setBusy(true); say('');
    try {
      const response = await sendMemberReport(origin, session, {
        targetType: 'message', targetId: target, reason: reason.trim(),
      }, key.current);
      if (current !== generation.current) return;
      if (response.ok) { choose(); say('Report sent. Nobody else is told.'); }
      else say(response.status === 409 ? 'This message is already reported.' : 'Could not send the report. Try again.');
    } catch {
      if (current === generation.current) say('Could not send the report. Try again.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return { target, choose, reason, edit, message, busy, send };
}
