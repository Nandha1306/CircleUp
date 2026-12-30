import { useEffect, useRef, useState } from 'react';
import { api, feedback } from '../../../../packages/browser/api';

/** Keep message text in memory only while this open report is being reviewed. */
export function ReportedMessage({ reportId, messageId, completed }: {
  reportId: string; messageId: string; completed(): void;
}) {
  const [text, setText] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, say] = useState('');
  const key = useRef('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function show() {
    setBusy(true); say(''); setText(undefined);
    try {
      const result = await api<{ id: string; body: string }>(`/admin/messages/${messageId}/preview`);
      if (mounted.current) setText(result.body);
    } catch (error) { if (mounted.current) say(feedback(error)); }
    finally { if (mounted.current) setBusy(false); }
  }

  async function remove() {
    setBusy(true); say(''); setText(undefined);
    key.current ||= crypto.randomUUID();
    try {
      await api(`/admin/messages/${messageId}/remove`, 'POST', { reason: reason.trim() }, key.current);
      // Use the existing decision contract; retrying after a lost response is safe.
      await api(`/admin/reports/${reportId}/resolve`, 'POST',
        { decision: 'resolved', reason: reason.trim() }, key.current);
      if (mounted.current) completed();
    } catch (error) { if (mounted.current) say(feedback(error)); }
    finally { if (mounted.current) setBusy(false); }
  }

  return <section aria-label="Reported message">
    <button type="button" className="admin-outline" disabled={busy} onClick={() => text === undefined ? void show() : setText(undefined)}>
      {text === undefined ? 'Show message' : 'Hide message'}
    </button>
    {text !== undefined && <blockquote style={{ whiteSpace: 'pre-wrap' }}>{text}</blockquote>}
    {!confirm ? <button type="button" className="admin-outline" disabled={busy} onClick={() => setConfirm(true)}>Remove message</button> : <div role="group" aria-label="Confirm message removal">
      <p>Remove this message for everyone?</p>
      <label>Reason for removal<textarea maxLength={1000} value={reason} disabled={busy}
        onChange={event => { setReason(event.target.value); key.current = ''; }} /></label>
      <button type="button" className="admin-danger" disabled={busy || !reason.trim()} onClick={() => void remove()}>Confirm remove message</button>
      <button type="button" className="admin-soft" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
    </div>}
    <p role="status">{message}</p>
  </section>;
}
