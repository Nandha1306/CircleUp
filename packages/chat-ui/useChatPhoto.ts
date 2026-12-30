import { useMemo, useRef, useState } from 'react';
import { createMediaClient, maxPhotoBytes, newAttempt, type UploadAttempt } from '../media-client';
import type { MemberSessionAccess } from '../member-ui/session';

/** The photo picked for the next message, with what is already done for it. */
export interface ChosenPhoto {
  blob: Blob;
  name: string;
  /** An address the screen can show before the upload; only the phone has one. */
  uri?: string;
  /** Kept with the file, so sending again continues the upload instead of repeating it. */
  attempt: UploadAttempt;
  cancel: AbortController;
  id?: string;
  ready?: boolean;
}

const WAIT_MS = 60_000;
const CHECK_EVERY_MS = 1_500;

/** Why this file cannot be sent, or nothing when it can. */
export function photoRefusal(type: string, size: number): string | undefined {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return 'Choose a JPEG, PNG or WebP image.';
  if (!size || size > maxPhotoBytes) return 'Choose a photo up to 12 MiB.';

  return undefined;
}

/** Wait a moment, or stop waiting as soon as the signal is cancelled. */
function pause(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, CHECK_EVERY_MS);

    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });
}

/** Everything about the picked photo: choosing it, uploading it and waiting until it is checked. */
export function useChatPhoto({ origin, groupId, session }: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
}) {
  const client = useMemo(() => createMediaClient(origin + '/v1', () => session.access()), [origin, session]);
  const [chosen, setChosen] = useState<ChosenPhoto>();
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const current = useRef<ChosenPhoto | undefined>(undefined);

  /** Replace the picked photo, stopping any wait for the earlier one. */
  function put(next?: ChosenPhoto) {
    current.current?.cancel.abort();
    current.current = next;
    setChosen(next);
    setStatus('');
    setProblem('');
  }

  /** Pick a file; one that cannot be sent is refused and the earlier choice stays. */
  function choose(blob: Blob, name: string, uri?: string) {
    const refusal = photoRefusal(blob.type, blob.size);
    if (refusal) return setProblem(refusal);

    put({ blob, name, uri, attempt: newAttempt(), cancel: new AbortController() });
  }

  /** Upload and wait until the photo is ready; false means the message must not be sent. */
  async function prepare(photo: ChosenPhoto, signal: AbortSignal): Promise<boolean> {
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    const sources = [signal, photo.cancel.signal];

    for (const source of sources) {
      source.addEventListener('abort', stop);
      if (source.aborted) stop();
    }

    setProblem('');

    try {
      if (!photo.ready) {
        if (!photo.id) {
          setStatus('Uploading photo…');
          const uploaded = await client.upload(
            groupId,
            photo.blob,
            '',
            photo.attempt,
            percent => {
              if (current.current === photo) setStatus(`Uploading photo… ${percent}%`);
            },
            stopping.signal,
          );

          photo.id = uploaded.id;
        }

        if (current.current === photo) setStatus('Checking photo…');
        const until = Date.now() + WAIT_MS;

        while (!photo.ready) {
          const { status: state } = await client.get(groupId, photo.id, stopping.signal);
          if (state === 'rejected') throw new Error('This photo could not be used. Choose another one.');
          if (state === 'ready') photo.ready = true;
          else if (Date.now() >= until) throw new Error('The photo is still being checked. Try again in a moment.');
          else await pause(stopping.signal);

          if (stopping.signal.aborted) return false;
        }
      }

      if (current.current === photo) setStatus('');

      return !stopping.signal.aborted;
    } catch (reason) {
      // A media problem is shown beside the photo: it says nothing about access to the chat.
      if (!stopping.signal.aborted) {
        setStatus('');
        setProblem(reason instanceof Error ? reason.message : 'Cannot send this photo. Try again.');
      }

      return false;
    } finally {
      for (const source of sources) source.removeEventListener('abort', stop);
    }
  }

  return {
    client,
    chosen,
    status,
    problem,
    choose,
    fail: setProblem,
    remove: () => put(undefined),
    prepare,
    /** Clear the photo that was sent, but not one picked while it was on its way. */
    sent: (photo: ChosenPhoto) => {
      if (current.current === photo) put(undefined);
    },
  };
}
