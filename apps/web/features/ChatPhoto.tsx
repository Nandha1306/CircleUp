import React, { useEffect, useState } from 'react';
import type { useChatPhoto } from '../../../packages/chat-ui/useChatPhoto';
import type { MediaClient } from '../../../packages/media-client';

/** The photo of one message. It is loaded privately and released when it leaves the screen. */
export function ChatPhoto({ client, groupId, photoId, author }: {
  client: MediaClient;
  groupId: string;
  photoId: string;
  author: string;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let objectUrl: string | undefined;
    setUrl(undefined);
    setFailed(false);

    void client.content(groupId, photoId, 'thumbnail', abort.signal).then(
      blob => {
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      },
      () => {
        if (!abort.signal.aborted) setFailed(true);
      },
    );

    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, groupId, photoId]);

  return url && !failed
    ? <img className="cc-photo" src={url} alt={'Photo from ' + author} onError={() => setFailed(true)} />
    : <div className="cc-photo">{failed ? 'Photo not available' : 'Loading photo…'}</div>;
}

/** Pick or remove the photo of the next message, and follow its upload. */
export function PhotoDraft({ photo }: { photo: ReturnType<typeof useChatPhoto> }) {
  return <div className="cc-draft">
    <label>
      Add photo
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={event => {
          const file = event.target.files?.[0];
          // Cleared so that the same file can be picked again after "Remove photo".
          event.target.value = '';
          if (file) photo.choose(file, file.name);
        }}
      />
    </label>
    {photo.chosen && <>
      <span>{photo.chosen.name}</span>
      <button type="button" className="cc-quiet" onClick={photo.remove}>Remove photo</button>
      <small>The photo is also added to the circle's album.</small>
    </>}
    <p role="status" className={photo.problem ? 'cc-problem' : undefined}>{photo.problem || photo.status}</p>
  </div>;
}
