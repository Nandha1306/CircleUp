import React, { useEffect, useRef, useState } from 'react';
import type { MediaClient, Photo } from '../../../packages/media-client';
import { photoTimings, enablePhotoTimings } from '../../../packages/media-client/timing';
import { useFolders } from '../../../packages/media-client/useFolders';
import { useAlbum } from '../../../packages/media-client/useAlbum';
import { useReport } from '../../../packages/media-client/useReport';

if (import.meta.env.DEV && import.meta.env.VITE_MEDIA_TIMING === '1') enablePhotoTimings('web');

/** Download the measured image loading times during development. */
function exportTimings() {
  const blob = new Blob([JSON.stringify(photoTimings.report(), null, 2)], {
    type: 'application/json',
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'circleup-image-timings.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Load one private thumbnail and show its loading or failed state. */
function Thumbnail({
  photo,
  client,
  group,
  onError,
}: {
  photo: Photo;
  client: MediaClient;
  group: string;
  onError: (e: unknown) => void;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    let objectUrl: string | undefined;
    setFailed(false);

    void client
      .content(group, photo.id, 'thumbnail', abort.signal)
      .then(blob => {
        if (abort.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(e => {
        if (!abort.signal.aborted) {
          photoTimings.fail(photo.id, 'preview-failed');
          setFailed(true);
          if ((e as { status?: number })?.status === 401) onError(e);
        }
      });

    return () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, group, photo.id, onError]);

  return url ? (
    <img
      src={url}
      alt={photo.caption || 'Shared photo'}
      loading="lazy"
      onLoad={() => photoTimings.mark(photo.id, 'previewVisible')}
      onError={() => photoTimings.fail(photo.id, 'preview-failed')}
    />
  ) : (
    <div className="photo-placeholder">{failed ? 'Preview unavailable' : 'Loading preview…'}</div>
  );
}

/** Show a circle's photos and folders in the browser. */
export function Album({
  client,
  group,
  canManage = false,
}: {
  client: MediaClient;
  group: string;
  canManage?: boolean;
}) {
  const [filter, setFilter] = useState<string>();
  const album = useAlbum(client, group, true, filter);
  const folders = useFolders(client, group);
  const report = useReport(client, group);

  const [action, setAction] = useState<{
    kind: 'create' | 'rename' | 'delete' | 'move';
    id?: string;
  }>();

  const [name, setName] = useState('');
  const [destination, setDestination] = useState('unfiled');
  const actionScope = useRef(new AbortController());

  useEffect(() => {
    actionScope.current = new AbortController();
    setFilter(undefined);
    setAction(undefined);
    return () => actionScope.current.abort();
  }, [group, client]);

  useEffect(() => {
    /** Clear private content when the tab is hidden, and reload it when the tab returns. */
    const cancel = () => {
      if (document.visibilityState !== 'visible') {
        setAction(undefined);
        setConfirming(undefined);
        report.close();
        closePreview();
        downloads.current.abort();
        actionScope.current.abort();
        folders.clear();
      } else {
        actionScope.current = new AbortController();
        downloads.current = new AbortController();
        void folders.refresh();
      }
    };

    document.addEventListener('visibilitychange', cancel);
    return () => document.removeEventListener('visibilitychange', cancel);
  }, [folders.clear, folders.refresh, report.close]);

  useEffect(() => {
    if (!canManage) {
      actionScope.current.abort();
      actionScope.current = new AbortController();
      setAction(undefined);
    }
  }, [canManage]);

  useEffect(() => {
    if (album.eventCleared) folders.clear();
    else if (album.eventVersion) void folders.refresh();
  }, [album.eventVersion, album.eventCleared, folders.refresh, folders.clear]);

  /** Switch folder and cancel any work started in the previous one. */
  function navigate(value?: string) {
    actionScope.current.abort();
    actionScope.current = new AbortController();
    downloads.current.abort();
    downloads.current = new AbortController();
    setAction(undefined);
    setConfirming(undefined);
    setDeleting(undefined);
    setDownloading(undefined);
    report.close();
    closePreview();
    setFilter(value);
  }

  /** Open one folder form. Only the circle owner can do this. */
  function open(kind: 'create' | 'rename' | 'delete' | 'move', id?: string) {
    if (!canManage || document.visibilityState !== 'visible') return;
    setName(kind === 'rename' ? (folders.items.find(f => f.id === id)?.name ?? '') : '');
    setDestination('unfiled');
    setAction({ kind, id });
  }

  /** Send the open folder form, then refresh the album. */
  async function save() {
    if (!action || !canManage || document.visibilityState !== 'visible') return;
    const signal = actionScope.current.signal;
    let ok = false;
    if (action.kind === 'create')
      ok = await folders.mutate('create', [group, name.trim()], (key, s) =>
        client.createFolder(group, name, key, s),
      );

    if (action.kind === 'rename' && action.id) {
      const id = action.id;

      ok = await folders.mutate('rename', [group, id, name.trim()], (key, s) =>
        client.renameFolder(group, id, name, key, s),
      );
    }

    if (action.kind === 'delete' && action.id) {
      const id = action.id;

      ok = await folders.mutate('delete', [group, id], (key, s) =>
        client.deleteFolder(group, id, key, s),
      );

      if (ok && !signal.aborted && filter === id) navigate();
    }

    if (action.kind === 'move' && action.id) {
      const id = action.id;
      const target = destination === 'unfiled' ? null : destination;

      ok = await folders.mutate('move', [group, id, target], (key, s) =>
        client.movePhoto(group, id, target, key, s),
      );
    }

    if (ok && !signal.aborted) {
      setAction(undefined);
      await album.refresh();
    }
  }

  /** Set or clear a folder's cover photo. */
  async function cover(id: string, photoId: string | null) {
    if (!canManage || document.visibilityState !== 'visible') return;
    const signal = actionScope.current.signal;

    const ok = await folders.mutate('cover', [group, id, photoId], (key, s) =>
      client.setCover(group, id, photoId, key, s),
    );

    if (ok && !signal.aborted) await album.refresh();
  }

  const [downloading, setDownloading] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const [deleting, setDeleting] = useState<string>();
  const alive = useRef(true);
  const [preview, setPreview] = useState<{ id: string; url: string; caption: string }>();

  const previewUrl = useRef<string | undefined>(undefined),
    dialog = useRef<HTMLDialogElement>(null);

  /** Close the preview and free the memory its image used. */
  function closePreview() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = undefined;
    setPreview(undefined);
  }

  useEffect(() => {
    if (preview) dialog.current?.showModal();
  }, [preview]);

  useEffect(() => {
    if (album.error) {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = undefined;
      setPreview(undefined);
    }
  }, [album.error]);

  useEffect(
    () => () => {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  const downloads = useRef(new AbortController());

  useEffect(() => {
    downloads.current = new AbortController();
    return () => downloads.current.abort();
  }, [group, client]);

  useEffect(() => {
    alive.current = true;
    setConfirming(undefined);
    setDeleting(undefined);

    return () => {
      alive.current = false;
      setConfirming(undefined);
    };
  }, [group, client]);

  useEffect(() => {
    const background = () => {
      if (document.visibilityState !== 'visible') setConfirming(undefined);
    };

    document.addEventListener('visibilitychange', background);
    return () => document.removeEventListener('visibilitychange', background);
  }, []);

  useEffect(() => {
    /** Refresh the album when the member returns to the window. */
    const visible = () => {
      if (document.visibilityState === 'visible') {
        void album.refresh();
        void folders.refresh();
      }
    };

    window.addEventListener('focus', visible);
    return () => window.removeEventListener('focus', visible);
  }, [album.refresh, folders.refresh]);

  /** Load the full approved photo into the preview. */
  async function viewPhoto(photo: Photo) {
    const signal = downloads.current.signal;

    try {
      const blob = await client.content(group, photo.id, 'download', signal);
      if (signal.aborted) return;
      closePreview();
      previewUrl.current = URL.createObjectURL(blob);

      setPreview({
        id: photo.id,
        url: previewUrl.current,
        caption: photo.caption || 'Shared photo',
      });
    } catch (e) {
      if (!signal.aborted) album.fail(e);
    }
  }

  /** Save the approved photo to the member's computer. */
  async function download(photo: Photo) {
    setDownloading(photo.id);
    const signal = downloads.current.signal;

    try {
      const blob = await client.content(group, photo.id, 'download', signal);
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `circleup-${photo.id}.webp`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!signal.aborted) album.fail(e);
    } finally {
      if (!signal.aborted) setDownloading(undefined);
    }
  }

  return (
    <section aria-label="Shared album">
      {photoTimings.enabled && (
        <button onClick={exportTimings}>Export image timing evidence</button>
      )}
      <div className="album-heading">
        <div>
          <p className="eyebrow">SHARED MOMENTS</p>
          <h2>Your group album</h2>
          <p>Keep the moments that bring you together.</p>
          <p>Only the uploader or group owner can delete photos.</p>
        </div>
        <button
          className="secondary"
          disabled={album.loading}
          onClick={() => {
            void album.refresh();
            void folders.refresh();
          }}
        >
          Refresh album
        </button>
      </div>
      <section aria-label="Album folders" className="upload-card">
        <h3>Folders</h3>
        <div>
          <button className="secondary" aria-pressed={!filter} onClick={() => navigate()}>
            All photos
          </button>
          <button
            className="secondary"
            aria-pressed={filter === 'unfiled'}
            onClick={() => navigate('unfiled')}
          >
            Unfiled
          </button>
          {canManage && (
            <button className="secondary" disabled={folders.busy} onClick={() => open('create')}>
              New folder
            </button>
          )}
        </div>
        {folders.error && <p role="alert">{folders.error}</p>}
        {folders.loading && <p role="status">Loading folders…</p>}
        {!folders.loading && !folders.error && !folders.items.length && <p>No folders yet.</p>}
        <div className="photo-grid">
          {folders.items.map(folder => (
            <article className="photo-card" key={folder.id}>
              {folder.coverPhotoId && (
                <Thumbnail
                  photo={{ id: folder.coverPhotoId, status: 'ready' }}
                  client={client}
                  group={group}
                  onError={album.fail}
                />
              )}
              <button
                className="secondary"
                aria-pressed={filter === folder.id}
                onClick={() => navigate(folder.id)}
              >
                {folder.name}
              </button>
              {canManage && (
                <>
                  <button
                    className="secondary"
                    disabled={folders.busy}
                    onClick={() => open('rename', folder.id)}
                  >
                    Rename folder
                  </button>
                  <button
                    className="secondary"
                    disabled={folders.busy}
                    onClick={() => open('delete', folder.id)}
                  >
                    Delete folder
                  </button>
                  {folder.coverPhotoId && (
                    <button
                      className="secondary"
                      disabled={folders.busy}
                      onClick={() => void cover(folder.id, null)}
                    >
                      Clear folder cover
                    </button>
                  )}
                </>
              )}
            </article>
          ))}
        </div>
        {folders.next && (
          <button
            className="secondary"
            disabled={folders.loading}
            onClick={() => void folders.refresh(folders.next)}
          >
            Load more folders
          </button>
        )}
        {action && canManage && (
          <div role="group" aria-label="Folder action">
            {(action.kind === 'create' || action.kind === 'rename') && (
              <label>
                Folder name
                <input value={name} maxLength={80} onChange={e => setName(e.target.value)} />
              </label>
            )}
            {action.kind === 'delete' && (
              <p>Delete this folder? Its photos will be unfiled, not deleted.</p>
            )}
            {action.kind === 'move' && (
              <label>
                Destination folder
                <select
                  aria-label="Destination folder"
                  value={destination}
                  onChange={e => setDestination(e.target.value)}
                >
                  <option value="unfiled">Unfiled</option>
                  {folders.items.map(f => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              disabled={
                folders.busy ||
                ((action.kind === 'create' || action.kind === 'rename') && !name.trim())
              }
              onClick={() => void save()}
            >
              {folders.busy
                ? 'Saving…'
                : action.kind === 'create'
                  ? 'Create folder'
                  : action.kind === 'rename'
                    ? 'Save folder name'
                    : action.kind === 'delete'
                      ? 'Confirm delete folder'
                      : 'Save destination'}
            </button>
            <button
              className="secondary"
              disabled={folders.busy}
              onClick={() => setAction(undefined)}
            >
              Cancel
            </button>
          </div>
        )}
      </section>
      <div className="upload-card">
        <div>
          <h3>Add a moment</h3>
          <p>JPEG, PNG or WebP · up to 12 MiB</p>
        </div>
        <label className="file-picker">
          Choose photo
          <input
            aria-label="Choose photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={album.busy}
            onChange={e => {
              album.select(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        {album.source && (
          <>
            <p>{(album.source.size / 1_000_000).toFixed(1)} MB selected</p>
            <label>
              Caption
              <input
                value={album.caption}
                maxLength={200}
                disabled={album.busy}
                onChange={e => album.setCaption(e.target.value)}
                placeholder="What made this moment special?"
              />
            </label>
            <button disabled={album.busy} onClick={() => void album.upload()}>
              {album.busy ? 'Uploading…' : album.error ? 'Retry upload' : 'Upload photo'}
            </button>
            <button className="secondary" disabled={album.busy} onClick={() => album.select()}>
              Remove selection
            </button>
          </>
        )}
        {album.busy && (
          <label>
            Uploading {album.progress}%
            <progress aria-label="Photo upload progress" value={album.progress} max={100} />
          </label>
        )}
      </div>
      {album.error && (
        <p role="alert" className="error">
          {album.error}
        </p>
      )}
      {!report.photoId && report.message && <p role="status">{report.message}</p>}
      {album.loading && <p role="status">Loading album…</p>}
      {!album.items.length && !album.loading && !album.error && (
        <div className="empty">
          <h3>Your story starts here</h3>
          <p>Add your first photo to this shared space.</p>
        </div>
      )}
      <div className="photo-grid">
        {album.items.map(photo => (
          <article className="photo-card" key={photo.id}>
            {photo.status === 'ready' ? (
              <Thumbnail photo={photo} client={client} group={group} onError={album.fail} />
            ) : (
              <div className="photo-placeholder">
                {photo.status === 'rejected'
                  ? 'Photo could not be approved'
                  : 'Preparing your photo…'}
              </div>
            )}
            <div className="photo-info">
              <p>{photo.caption || 'A shared moment'}</p>
              <span className={'status ' + photo.status}>
                {photo.status === 'ready'
                  ? 'Ready'
                  : photo.status === 'rejected'
                    ? 'Not approved'
                    : 'Processing'}
              </span>
              {photo.status === 'ready' && (
                <button className="secondary" onClick={() => void viewPhoto(photo)}>
                  View photo
                </button>
              )}
              {photo.status === 'ready' && (
                <button
                  className="secondary"
                  disabled={downloading === photo.id || !!deleting}
                  onClick={() => void download(photo)}
                >
                  Download photo
                </button>
              )}
              {canManage && (
                <>
                  <button
                    className="secondary"
                    disabled={folders.busy}
                    onClick={() => open('move', photo.id)}
                  >
                    Move photo
                  </button>
                  {photo.status === 'ready' && photo.folderId && (
                    <button
                      className="secondary"
                      disabled={folders.busy}
                      onClick={() => void cover(photo.folderId!, photo.id)}
                    >
                      Set as folder cover
                    </button>
                  )}
                </>
              )}
              <button
                className="secondary"
                disabled={!!deleting}
                onClick={() => setConfirming(photo.id)}
              >
                Delete photo
              </button>
              {photo.status === 'ready' && (
                <button className="secondary" onClick={() => report.open(photo.id)}>
                  Report photo
                </button>
              )}
              {report.photoId === photo.id && (
                <div role="group" aria-label="Report photo">
                  <label>
                    Why are you reporting this photo?
                    <textarea
                      maxLength={1000}
                      value={report.reason}
                      disabled={report.busy}
                      onChange={e => report.setReason(e.target.value)}
                    />
                  </label>
                  {report.message && <p role="alert">{report.message}</p>}
                  <button
                    disabled={report.busy || !report.reason.trim()}
                    onClick={() => void report.send()}
                  >
                    {report.busy ? 'Sending…' : 'Send report'}
                  </button>
                  <button className="secondary" onClick={report.close}>
                    Cancel
                  </button>
                </div>
              )}
              {confirming === photo.id && (
                <div role="group" aria-label="Confirm photo deletion">
                  <p>Delete this photo from the shared album? You can’t undo this.</p>
                  <button className="secondary" onClick={() => setConfirming(undefined)}>
                    Cancel
                  </button>
                  <button
                    disabled={!!deleting}
                    onClick={() => {
                      if (document.visibilityState !== 'visible') return;
                      setConfirming(undefined);
                      setDeleting(photo.id);
                      if (preview?.id === photo.id) closePreview();
                      downloads.current.abort();
                      downloads.current = new AbortController();
                      const operation = downloads.current.signal;

                      void album.remove(photo.id).finally(() => {
                        if (!operation.aborted) void folders.refresh();
                        if (alive.current && !operation.aborted) setDeleting(undefined);
                      });
                    }}
                  >
                    Delete photo
                  </button>
                </div>
              )}
            </div>
          </article>
        ))}
      </div>
      {preview && (
        <dialog ref={dialog} aria-label="Photo preview" onClose={closePreview}>
          <button className="secondary" onClick={() => dialog.current?.close()}>
            Close preview
          </button>
          <img
            src={preview.url}
            alt={preview.caption}
            style={{
              display: 'block',
              maxWidth: '80vw',
              maxHeight: '75vh',
              objectFit: 'contain',
              marginTop: 16,
            }}
          />
          <p>{preview.caption}</p>
        </dialog>
      )}
      {album.next && (
        <button
          className="secondary"
          disabled={album.loading}
          onClick={() => void album.refresh(album.next)}
        >
          Load more photos
        </button>
      )}
    </section>
  );
}
