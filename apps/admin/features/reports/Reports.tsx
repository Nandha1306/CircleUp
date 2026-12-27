import { useEffect, useState } from 'react';
import { api, feedback, HttpError } from '../../../../packages/browser/api';

type Report = {
  id: string;
  target: { targetType: string; targetId: string; reason: string };
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
};
type Decision = { report: Report; decision: 'resolved' | 'dismissed'; reason: string; key: string };

type Removal = { report: Report; reason: string; key: string };

/** Show one image from memory, and forget it when it leaves the screen. */
function ReportedPhoto({ image }: { image: Blob }) {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const address = URL.createObjectURL(image);
    setUrl(address);

    return () => URL.revokeObjectURL(address);
  }, [image]);

  return url ? <img src={url} alt="Reported photo" style={{ display: 'block', maxWidth: '100%', maxHeight: 480 }} /> : null;
}

/** The report queue: read what members reported and close each report with a reason. */
export function Reports() {
  const [reports, setReports] = useState<Report[]>();
  const [cursor, setCursor] = useState<string>();
  const [openOnly, setOpenOnly] = useState(true);
  const [pending, setPending] = useState<Decision>();
  const [message, setMessage] = useState('');
  const [removal, setRemoval] = useState<Removal>();
  const [shown, setShown] = useState<{ reportId: string; image: Blob }>();
  const [busy, setBusy] = useState(false);

  /** Show a refusal, and hide everything when admin access has ended. */
  function refused(error: unknown) {
    if (error instanceof HttpError && [401, 403].includes(error.status)) {
      setReports(undefined);
      setCursor(undefined);
      setPending(undefined);
      setRemoval(undefined);
      setShown(undefined);
      setMessage('Admin sign-in with the reports permission is required.');
    } else setMessage(feedback(error));
  }

  /** Load the newest reports, or the next page. */
  async function load(after?: string) {
    setBusy(true);
    setMessage('');
    setShown(undefined);

    try {
      const page = await api<{ items: Report[]; nextCursor?: string }>(
        '/admin/reports' + (after ? '?cursor=' + encodeURIComponent(after) : ''),
      );
      setReports(loaded => (after && loaded ? [...loaded, ...page.items] : page.items));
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
      setReports(loaded => loaded?.map(report => (report.id === updated.id ? updated : report)));
      setPending(undefined);
      setShown(undefined);
      setMessage('Report ' + updated.status + '.');
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) {
        setPending(undefined);
        setMessage('This report is already closed. Press Refresh.');
      } else refused(error);
    } finally {
      setBusy(false);
    }
  }

  /** Load the reported photo. Every look is saved in the audit log. */
  async function showPhoto(report: Report) {
    setBusy(true);
    setMessage('');

    try {
      const image = await api<Blob>(`/admin/photos/${report.target.targetId}/preview`);
      setShown({ reportId: report.id, image });
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        setMessage('This photo is not available, or its report is already closed. Press Refresh.');
      } else refused(error);
    } finally {
      setBusy(false);
    }
  }

  /** Remove the reported photo. Its open reports then close, unless the photo was already deleted. */
  async function removePhoto() {
    if (!removal) return;
    setBusy(true);
    setMessage('');

    try {
      await api(
        `/admin/photos/${removal.report.target.targetId}/remove`,
        'POST',
        { reason: removal.reason.trim() },
        removal.key,
      );
      setRemoval(undefined);
      setShown(undefined);
      // The answer is the same when a member deleted the photo first, and then no report closes.
      setMessage(
        'The photo is gone. Press Refresh in a moment. If this report is still open, ' +
          'the photo was already deleted, so resolve the report yourself.',
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        setRemoval(undefined);
        setMessage('No photo has this ID. Now resolve or dismiss the report.');
      } else refused(error);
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

          {report.status === 'open' && report.target.targetType === 'photo' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => (shown?.reportId === report.id ? setShown(undefined) : showPhoto(report))}
            >
              {shown?.reportId === report.id ? 'Hide photo' : 'Show photo'}
            </button>
          )}

          {report.status === 'open' &&
            report.target.targetType === 'photo' &&
            removal?.report.id !== report.id && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRemoval({ report, reason: '', key: crypto.randomUUID() })}
              >
                Remove photo
              </button>
            )}

          {shown?.reportId === report.id && <ReportedPhoto image={shown.image} />}

          {removal?.report.id === report.id && (
            <div role="group" aria-label="Confirm photo removal">
              <p>Remove this photo for everyone? You can’t undo this.</p>
              <label>
                Reason for removal
                <textarea
                  maxLength={1000}
                  value={removal.reason}
                  onChange={event =>
                    setRemoval({ ...removal, reason: event.target.value, key: crypto.randomUUID() })
                  }
                />
              </label>
              <button type="button" disabled={busy || !removal.reason.trim()} onClick={removePhoto}>
                Confirm remove
              </button>
              <button type="button" disabled={busy} onClick={() => setRemoval(undefined)}>
                Cancel
              </button>
            </div>
          )}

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
