import { useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';

type Report = {
  id: string;
  target: { targetType: string; targetId: string; reason: string };
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
};
type Decision = { report: Report; decision: 'resolved' | 'dismissed'; reason: string; key: string };

/** The report queue: read what members reported and close each report with a reason. */
export function Reports() {
  const [reports, setReports] = useState<Report[]>();
  const [cursor, setCursor] = useState<string>();
  const [openOnly, setOpenOnly] = useState(true);
  const [pending, setPending] = useState<Decision>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  /** Show a refusal, and hide everything when admin access has ended. */
  function refused(error: unknown) {
    if (error instanceof HttpError && [401, 403].includes(error.status)) {
      setReports(undefined);
      setCursor(undefined);
      setPending(undefined);
      setMessage('Admin sign-in with the reports permission is required.');
    } else setMessage(feedback(error));
  }

  /** Load the newest reports, or the next page. */
  async function load(after?: string) {
    setBusy(true);
    setMessage('');

    try {
      const page = await api<{ items: Report[]; nextCursor?: string }>(
        '/admin/reports' + (after ? '?cursor=' + encodeURIComponent(after) : ''),
      );
      setReports(shown => (after && shown ? [...shown, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (error) {
      refused(error);
    } finally {
      setBusy(false);
    }
  }

  /** Save the decision; pressing again with the same text is safe. */
  async function decide() {
    if (!pending) return;
    setBusy(true);
    setMessage('');

    try {
      const updated = await api<Report>(
        `/admin/reports/${pending.report.id}/resolve`,
        'POST',
        { decision: pending.decision, reason: pending.reason.trim() },
        pending.key,
      );
      setReports(shown => shown?.map(report => (report.id === updated.id ? updated : report)));
      setPending(undefined);
      setMessage('Report ' + updated.status + '.');
    } catch (error) {
      refused(error);
    } finally {
      setBusy(false);
    }
  }

  const visible = reports?.filter(report => !openOnly || report.status === 'open') ?? [];

  return (
    <section>
      <h2>Reports</h2>
      <p>To act on a person or a circle, copy the ID and use Users or Group Moderation.</p>
      <button type="button" disabled={busy} onClick={() => load()}>
        {reports ? 'Refresh' : 'Load reports'}
      </button>
      <p role="status">{busy ? 'Loading…' : message}</p>

      {reports && (
        <label>
          <input
            type="checkbox"
            checked={openOnly}
            onChange={event => setOpenOnly(event.target.checked)}
          />
          Open reports only
        </label>
      )}
      {reports && !visible.length && <p>No reports to show.</p>}

      {visible.map(report => (
        <article key={report.id}>
          <strong>
            {report.target.targetType} · {report.status}
          </strong>
          <p>{report.target.reason}</p>
          <p>
            <code>{report.target.targetId}</code> · {new Date(report.createdAt).toLocaleString()}
          </p>

          {report.status === 'open' && pending?.report.id !== report.id &&
            (['resolved', 'dismissed'] as const).map(decision => (
              <button
                key={decision}
                type="button"
                disabled={busy}
                onClick={() =>
                  setPending({ report, decision, reason: '', key: crypto.randomUUID() })
                }
              >
                {decision === 'resolved' ? 'Resolve' : 'Dismiss'}
              </button>
            ))}

          {pending?.report.id === report.id && (
            <>
              <label>
                Reason
                <textarea
                  maxLength={1000}
                  value={pending.reason}
                  onChange={event =>
                    setPending({ ...pending, reason: event.target.value, key: crypto.randomUUID() })
                  }
                />
              </label>
              <button type="button" disabled={busy || !pending.reason.trim()} onClick={decide}>
                {pending.decision === 'resolved' ? 'Confirm resolve' : 'Confirm dismiss'}
              </button>
              <button type="button" disabled={busy} onClick={() => setPending(undefined)}>
                Cancel
              </button>
            </>
          )}
        </article>
      ))}

      {cursor && (
        <button type="button" disabled={busy} onClick={() => load(cursor)}>
          More
        </button>
      )}
    </section>
  );
}
