import React, { useEffect, useRef, useState } from 'react';
import { mayDelete, type MediaClient, type Photo } from '../../../packages/media-client';
import { photoTimings, enablePhotoTimings } from '../../../packages/media-client/timing';
import { useFolders } from '../../../packages/media-client/useFolders';
import { useAlbum } from '../../../packages/media-client/useAlbum';
import { useReport } from '../../../packages/media-client/useReport';
import { Dialog } from '../../../packages/browser/ui';
import './album-redesign.css';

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
  const [uploadOpen, setUploadOpen] = useState(false);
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
  const opener = useRef<HTMLElement | null>(null);
  const cancelFolder = useRef<HTMLButtonElement>(null);
  const foldersHeading = useRef<HTMLHeadingElement>(null);
  // Set only by Cancel and a successful save, so hiding the tab or changing folder keeps focus put.
  const returnFocus = useRef(false);

  // The form is drawn away from its button, so bring the keyboard and the page to it.
  useEffect(() => {
    if (action?.kind === 'delete') cancelFolder.current?.focus();
    if (!action && returnFocus.current) {
      returnFocus.current = false;
      (opener.current?.isConnected ? opener.current : foldersHeading.current)?.focus();
    }
  }, [action]);

  /** Close the form and hand the focus back to where it was opened. */
  function closeForm() {
    returnFocus.current = true;
    setAction(undefined);
  }

  useEffect(() => {
    actionScope.current = new AbortController();
    setFilter(undefined);
    setAction(undefined);
    setOpenId(undefined);
    setDeleteFailed(undefined);
    return () => actionScope.current.abort();
  }, [group, client]);

  useEffect(() => {
    /** Clear private content when the tab is hidden, and reload it when the tab returns. */
    const cancel = () => {
      if (document.visibilityState !== 'visible') {
        setAction(undefined);
        setUploadOpen(false);
        setConfirming(undefined);
        report.close();
        closePreview();
        setOpenId(undefined);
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
    setOpenId(undefined);
    setDeleteFailed(undefined);
    setFilter(value);
  }

  /** Open one folder form. Only the circle owner can do this. */
  function open(kind: 'create' | 'rename' | 'delete' | 'move', id?: string) {
    if (!canManage || document.visibilityState !== 'visible') return;
    opener.current = document.activeElement as HTMLElement | null;
    returnFocus.current = false;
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

      if (ok && !signal.aborted && filter === id) {
        navigate();
        closeForm();
      }
    }

    if (action.kind === 'move' && action.id) {
      const id = action.id;
      const target = destination === 'unfiled' ? null : destination;

      ok = await folders.mutate('move', [group, id, target], (key, s) =>
        client.movePhoto(group, id, target, key, s),
      );
    }

    if (ok && !signal.aborted) {
      // A photo moved out of the shown folder takes its button with it.
      if (action.kind === 'move' && filter && filter !== destination) opener.current = null;
      closeForm();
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
  const [openId, setOpenId] = useState<string>();
  const [viewFailed, setViewFailed] = useState<'gone' | 'failed'>();
  const [deleteFailed, setDeleteFailed] = useState<{ id: string; gone: boolean }>();

  const previewUrl = useRef<string | undefined>(undefined);

  /** Close the preview and free the memory its image used. */
  function closePreview() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = undefined;
    setPreview(undefined);
  }

  useEffect(() => {
    if (album.lost || (album.error && !album.items.length)) {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = undefined;
      setPreview(undefined);
    }
  }, [album.error, album.lost, album.items.length]);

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

  /** Open one photo on its own view and load the full approved image. */
  async function viewPhoto(photo: Photo) {
    const signal = downloads.current.signal;
    closePreview();
    setViewFailed(undefined);
    setOpenId(photo.id);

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
      if (signal.aborted) return;
      const status = (e as { status?: number })?.status;
      if (status === 401) return album.fail(e);
      setViewFailed(status === 404 ? 'gone' : 'failed');
    }
  }

  /** Go back from one photo to its folder. */
  function back() {
    closePreview();
    setOpenId(undefined);
    setConfirming(undefined);
    report.close();
    // The photo may have changed while it was open.
    void album.refresh();
  }

  /** Delete after the member agreed, and keep a way to try again if it fails. */
  function remove(id: string) {
    if (document.visibilityState !== 'visible') return;
    setConfirming(undefined);
    setDeleteFailed(undefined);
    setDeleting(id);
    downloads.current.abort();
    downloads.current = new AbortController();
    const operation = downloads.current.signal;

    void album.remove(id).then(result => {
      if (operation.aborted) return;
      if (result === 'done' && openId === id) {
        closePreview();
        setOpenId(undefined);
      }
      if (result === 'failed' || result === 'gone') {
        setDeleteFailed({ id, gone: result === 'gone' });
      }
      void folders.refresh();
      if (alive.current) setDeleting(undefined);
    });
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
      if (!signal.aborted) album.photoFail(e);
    } finally {
      if (!signal.aborted) setDownloading(undefined);
    }
  }

  const opened = album.items.find(photo => photo.id === openId);
  const folderName =
    folders.items.find(folder => folder.id === filter)?.name ??
    (filter === 'unfiled' ? 'Unfiled' : 'your album');

  /** Ask before deleting, because it cannot be undone. */
  function confirmPanel(photo: Photo) {
    const from = folders.items.find(folder => folder.id === photo.folderId)?.name ?? 'the album';

    return (
      confirming === photo.id && (
        <div role="group" aria-label="Confirm photo deletion">
          <h4>Delete this photo?</h4>
          <p>It goes from {from} for everyone. You can’t undo this.</p>
          <button disabled={!!deleting} onClick={() => remove(photo.id)}>
            Delete photo
          </button>
          <button className="secondary" onClick={() => setConfirming(undefined)}>
            Keep it
          </button>
        </div>
      )
    );
  }

  /** The reason box for reporting one photo. */
  function reportPanel(photo: Photo) {
    return (
      report.photoId === photo.id && (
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
      )
    );
  }

  /** The result of a delete that did not go through. */
  const deleteNotice = deleteFailed && (
    <div role="alert" className="error">
      <h3>
        {deleteFailed.gone ? 'This photo is already gone' : 'We couldn’t delete the photo'}
      </h3>
      <p>
        {deleteFailed.gone
          ? 'Someone deleted it before you did.'
          : 'Check your connection. Nothing you did is lost.'}
      </p>
      {!deleteFailed.gone && (
        <button disabled={!!deleting} onClick={() => remove(deleteFailed.id)}>
          Try again
        </button>
      )}
    </div>
  );

  if (album.lost) {
    return (
      <section className="album-screen" aria-label="Shared album">
        <div className="empty" role="alert">
          <h3>
            {album.lost === 'member' ? 'You are no longer a member' : 'This feature is turned off'}
          </h3>
          <p>
            {album.lost === 'member'
              ? 'You left this circle or the owner removed you.'
              : 'Photos are off for this circle.'}
          </p>
          <button className="secondary" onClick={() => void album.refresh()}>
            Try again
          </button>
        </div>
      </section>
    );
  }

  if (openId) {
    return (
      <section className="album-screen" aria-label="Shared album">
        <button className="secondary" onClick={back}>
          Back to {folderName}
        </button>
        {!opened || viewFailed === 'gone' ? (
          <div className="empty">
            <h3>{viewFailed === 'gone' ? 'This photo is gone' : 'This photo is no longer in the list'}</h3>
            <p>{viewFailed === 'gone' ? 'The person who added it deleted it.' : 'The list changed. Go back to find it.'}</p>
          </div>
        ) : (
          <div className="photo-view-layout">
            <figure className="photo-viewer">
              {preview?.id === openId ? (
                <>
                  <img src={preview.url} alt={preview.caption} />
                  <figcaption>{preview.caption}</figcaption>
                </>
              ) : viewFailed ? (
                <div role="alert">
                  <h3>We couldn’t load the photo</h3>
                  <p>Check your connection. Nothing you did is lost.</p>
                  <button onClick={() => void viewPhoto(opened)}>Try again</button>
                </div>
              ) : (
                <p role="status">Loading the photo</p>
              )}
            </figure>
            <div className="photo-view-actions">
            {canManage && opened.folderId && (
              <button
                className="secondary"
                disabled={folders.busy}
                onClick={() => void cover(opened.folderId!, opened.id)}
              >
                Set as folder cover
              </button>
            )}
            <button
              className="secondary"
              disabled={downloading === opened.id || !!deleting}
              onClick={() => void download(opened)}
            >
              Download photo
            </button>
            <button className="secondary" onClick={() => report.open(opened.id)}>
              Report photo
            </button>
            {mayDelete(opened, canManage) && (
              <button
                className="secondary"
                disabled={!!deleting}
                onClick={() => setConfirming(opened.id)}
              >
                Delete photo
              </button>
            )}
            {deleting === opened.id && <p role="status">Deleting the photo…</p>}
            {!report.photoId && report.message && <p role="status">{report.message}</p>}
            {folders.error && <p role="alert">{folders.error}</p>}
            {reportPanel(opened)}
            {confirmPanel(opened)}
            {deleteNotice}
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="album-screen" aria-label="Shared album">
      {photoTimings.enabled && (
        <button onClick={exportTimings}>Export image timing evidence</button>
      )}
      <div className="album-heading">
        <div>
          <h2>Photos</h2>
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
        <h3 ref={foldersHeading} tabIndex={-1}>
          Folders
        </h3>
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
        {folders.error && !action && <p role="alert">{folders.error}</p>}
        {folders.loading && <p role="status">Loading folders…</p>}
        {!folders.loading && !folders.error && !folders.items.length && <p>No folders yet.</p>}
        <div className="photo-grid folder-grid">
          {folders.items.map(folder => (
            <article className="photo-card folder-card" key={folder.id}>
              {!folder.coverPhotoId && <div className="folder-landscape" aria-hidden="true" />}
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
          <Dialog title={action.kind === 'create' ? 'New folder' : action.kind === 'rename' ? 'Rename folder'
            : action.kind === 'delete' ? 'Delete folder?' : 'Move photo'}
            onClose={() => { if (!folders.busy) closeForm(); }}>
          <div className="folder-action">
            {action.kind === 'create' && <p>Everyone in this circle can add photos here.</p>}
            {folders.error && <p role="alert">{folders.error}</p>}
            {(action.kind === 'create' || action.kind === 'rename') && (
              <label>
                Folder name
                <input value={name} maxLength={80} disabled={folders.busy} onChange={e => setName(e.target.value)} />
              </label>
            )}
            {(action.kind === 'create' || action.kind === 'rename') && !name.trim() && (
              <p role="status">Give the folder a name so people can find it.</p>
            )}
            {action.kind === 'delete' && (
              <p>Delete this folder? Its photos will be unfiled, not deleted.</p>
            )}
            {action.kind === 'move' && (
              <label>
                Destination folder
                <select
                  aria-label="Destination folder"
                  disabled={folders.busy}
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
              ref={cancelFolder}
              disabled={folders.busy}
              onClick={closeForm}
            >
              Cancel
            </button>
          </div>
          </Dialog>
        )}
      </section>
      <button type="button" onClick={() => setUploadOpen(true)}>Add photos</button>
      {uploadOpen && <Dialog title="Adding photos" onClose={() => { if (!album.busy) setUploadOpen(false); }}>
      <div className="upload-card album-upload-drawer">
        <div>
          <h3>Add a moment</h3>
          <p>JPEG, PNG or WebP · up to 12 MiB each</p>
        </div>
        <label className="file-picker">
          Choose photo
          <input
            aria-label="Choose photo"
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            disabled={album.busy}
            onChange={e => {
              album.select([...(e.target.files ?? [])]);
              e.target.value = '';
            }}
          />
        </label>
        {album.queue.length > 0 && (
          <>
            <ul aria-label="Photos to upload">
              {album.queue.map((item, index) => (
                <li key={item.id}>
                  Photo {index + 1} · {(item.blob.size / 1_000_000).toFixed(1)} MB ·{' '}
                  {item.state === 'uploading' ? (
                    <>
                      Uploading {album.progress}%{' '}
                      <progress
                        aria-label="Photo upload progress"
                        value={album.progress}
                        max={100}
                      />
                    </>
                  ) : item.state === 'failed' ? (
                    <span role="alert">Didn’t upload. {item.message}</span>
                  ) : (
                    'Waiting'
                  )}
                  {item.state === 'failed' && (
                    <button disabled={album.busy} onClick={() => void album.upload(item.id)}>
                      Try again
                    </button>
                  )}
                  <button
                    className="secondary"
                    disabled={album.busy}
                    onClick={() => album.unselect(item.id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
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
              {album.busy
                ? 'Uploading…'
                : album.queue.length > 1
                  ? `Upload ${album.queue.length} photos`
                  : 'Upload photo'}
            </button>
          </>
        )}
        {album.error && <p role="alert">{album.error}</p>}
        <button type="button" className="secondary" disabled={album.busy} onClick={() => setUploadOpen(false)}>Done</button>
      </div>
      </Dialog>}
      {album.error && !deleteFailed && (
        <p role="alert" className="error">
          {album.error}
        </p>
      )}
      {!report.photoId && report.message && <p role="status">{report.message}</p>}
      {deleteNotice}
      {album.loading && <p role="status">Loading album…</p>}
      {album.error && !album.items.length && !album.loading && (
        <div className="empty">
          <h3>We couldn’t load {filter ? 'this folder' : 'the photos'}</h3>
          <p>Check your connection. Nothing you did is lost.</p>
          <button onClick={() => void album.refresh()}>Try again</button>
        </div>
      )}
      {!album.items.length && !album.loading && !album.error && (
        <div className="empty">
          <h3>{filter ? 'This folder is empty' : 'No photos yet'}</h3>
          <p>
            {filter
              ? 'Add photos and everyone in the circle can see them.'
              : 'Add the first ones and they’ll show up here for everyone.'}
          </p>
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
              {mayDelete(photo, canManage) && (
                <button
                  className="secondary"
                  disabled={!!deleting}
                  onClick={() => setConfirming(photo.id)}
                >
                  Delete photo
                </button>
              )}
              {photo.status === 'ready' && (
                <button className="secondary" onClick={() => report.open(photo.id)}>
                  Report photo
                </button>
              )}
              {reportPanel(photo)}
              {confirmPanel(photo)}
            </div>
          </article>
        ))}
      </div>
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
