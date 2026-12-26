import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaClient } from './index';
import { FolderOperationKeys } from './useFolders';

/** React state and actions for reporting one photo to the admins; web and phone share it. */
export function useReport(client: MediaClient, group: string) {
  const [photoId, setPhotoId] = useState<string>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef(new AbortController());
  const sending = useRef(false);
  // Outlives close(), so sending the same text again after a lost answer saves one report.
  const keys = useRef(new FolderOperationKeys());

  /** Close the box and drop any request still on its way. */
  const close = useCallback(() => {
    request.current.abort();
    request.current = new AbortController();
    sending.current = false;
    setPhotoId(undefined);
    setReason('');
    setBusy(false);
    setMessage('');
  }, []);

  useEffect(() => {
    close();
    keys.current.clear();

    return () => request.current.abort();
  }, [client, group, close]);

  /** Show the reason box under one photo. */
  function open(id: string) {
    close();
    setPhotoId(id);
  }

  /** Send the report once, even when Send is pressed twice. */
  async function send() {
    const text = reason.trim();
    if (!photoId || !text || sending.current) return;

    const signal = request.current.signal;
    const target = [photoId, text];
    sending.current = true;
    setBusy(true);
    setMessage('');

    try {
      await client.report(photoId, text, keys.current.key('report', target), signal);
      if (signal.aborted) return;
      keys.current.complete('report', target);
      setPhotoId(undefined);
      setReason('');
      setMessage('Report sent. An admin will look at it. Nobody else is told.');
    } catch (e) {
      if (!signal.aborted)
        setMessage(e instanceof Error ? e.message : 'Could not send the report. Please try again.');
    } finally {
      if (!signal.aborted) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  return { photoId, reason, setReason, busy, message, open, close, send };
}
