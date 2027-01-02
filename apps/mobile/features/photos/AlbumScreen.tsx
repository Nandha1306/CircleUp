import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  Image,
  ImageBackground,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { maxPhotoBytes, mayDelete, type MediaClient, type Photo } from '../../../../packages/media-client';
import { photoTimings, enablePhotoTimings } from '../../../../packages/media-client/timing';
import { useAlbum } from '../../../../packages/media-client/useAlbum';
import { useFolders } from '../../../../packages/media-client/useFolders';
import { useReport } from '../../../../packages/media-client/useReport';
import { DeleteConfirmation } from './confirmation';
import { Sheet } from '../shell/phoneUi';
import folderArtwork from '../../../../assets/redesign/sunset.png';

if (__DEV__ && process.env.EXPO_PUBLIC_MEDIA_TIMING === '1') {
  enablePhotoTimings(
    Platform.OS === 'ios' ? 'ios' : 'android',
    'unrecorded',
    String(Platform.Version),
  );
}

// Native FileReader works with React Native network blobs without requiring
// browser object URLs or retaining protected thumbnails on disk.
function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Cannot read photo.'));
    reader.readAsDataURL(blob);
  });
}

/** Load one private thumbnail and show its loading or failed state. */
function Preview({
  photo,
  client,
  group,
  onError,
  small = false,
}: {
  small?: boolean;
  photo: Photo;
  client: MediaClient;
  group: string;
  onError: (e: unknown) => void;
}) {
  const [uri, setUri] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setUri(undefined);
    setFailed(false);

    void client
      .content(group, photo.id, 'thumbnail', abort.signal)
      .then(dataUrl)
      .then(value => {
        if (!abort.signal.aborted) setUri(value);
      })
      .catch(e => {
        if (!abort.signal.aborted) {
          photoTimings.fail(photo.id, 'preview-failed');
          setFailed(true);
          if ((e as { status?: number })?.status === 401) onError(e);
        }
      });

    return () => abort.abort();
  }, [client, group, photo.id, onError]);

  return uri && !failed ? (
    <Image
      source={{ uri }}
      accessibilityLabel={photo.caption || 'Shared photo'}
      style={small ? styles.thumb : styles.image}
      onLoad={() => photoTimings.mark(photo.id, 'previewVisible')}
      onError={() => {
        photoTimings.fail(photo.id, 'preview-failed');
        setFailed(true);
      }}
    />
  ) : (
    <Text style={styles.placeholder}>{failed ? 'Preview unavailable' : 'Loading preview…'}</Text>
  );
}

/** Show a circle's photos and folders on the phone. */
export function AlbumScreen({
  client,
  group,
  canManage = false,
}: {
  client: MediaClient;
  group: string;
  canManage?: boolean;
}) {
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [filter, setFilter] = useState<string>();
  const [uploadOpen, setUploadOpen] = useState(false);
  const album = useAlbum(client, group, active, filter);
  const folders = useFolders(client, group, active);
  const report = useReport(client, group);

  const [action, setAction] = useState<{
    kind: 'create' | 'rename' | 'delete' | 'move';
    id?: string;
  }>();

  const [name, setName] = useState('');
  const [destination, setDestination] = useState('unfiled');
  const permission = useRef(canManage);
  permission.current = canManage;
  const actionEpoch = useRef(0);

  useEffect(() => {
    if (album.eventCleared) folders.clear();
    else if (album.eventVersion) void folders.refresh();
  }, [album.eventVersion, album.eventCleared, folders.refresh, folders.clear]);

  useEffect(() => {
    if (!canManage) setAction(undefined);
  }, [canManage]);

  /** Switch folder and cancel any work started in the previous one. */
  function navigate(value?: string) {
    ++actionEpoch.current;
    confirmation.current.cancel();
    report.close();
    downloads.current.abort();
    downloads.current = new AbortController();
    setAction(undefined);
    setPreview(undefined);
    setOpenId(undefined);
    setDeleteFailed(undefined);
    setFilter(value);
  }

  /** Open one folder form. Only the circle owner can do this. */
  function open(kind: 'create' | 'rename' | 'delete' | 'move', id?: string) {
    if (!permission.current || AppState.currentState !== 'active') return;
    ++actionEpoch.current;
    setName(kind === 'rename' ? (folders.items.find(f => f.id === id)?.name ?? '') : '');
    setDestination('unfiled');
    setAction({ kind, id });
  }

  /** Send the open folder form, then refresh the album. */
  async function save() {
    if (!action || !permission.current || AppState.currentState !== 'active') return;
    const epoch = actionEpoch.current;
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

      if (ok && epoch === actionEpoch.current && filter === id) navigate();
    }

    if (action.kind === 'move' && action.id) {
      const id = action.id,
        target = destination === 'unfiled' ? null : destination;

      ok = await folders.mutate('move', [group, id, target], (key, s) =>
        client.movePhoto(group, id, target, key, s),
      );
    }

    if (ok && epoch === actionEpoch.current) {
      setAction(undefined);
      await album.refresh();
    }
  }

  /** Set or clear a folder's cover photo. */
  async function cover(id: string, photoId: string | null) {
    if (!permission.current || AppState.currentState !== 'active') return;
    const epoch = actionEpoch.current;

    const ok = await folders.mutate('cover', [group, id, photoId], (key, s) =>
      client.setCover(group, id, photoId, key, s),
    );

    if (ok && epoch === actionEpoch.current) await album.refresh();
  }

  const alive = useRef(true),
    files = useRef(new Set<File>()),
    downloads = useRef(new AbortController()),
    confirmation = useRef(new DeleteConfirmation());

  const [sharing, setSharing] = useState(false);
  const [preview, setPreview] = useState<{ id: string; uri: string; caption: string }>();
  const [openId, setOpenId] = useState<string>();
  const [viewFailed, setViewFailed] = useState<'gone' | 'failed'>();
  const [deleteFailed, setDeleteFailed] = useState<{ id: string; gone: boolean }>();

  useEffect(() => {
    if (!active || album.lost) setPreview(undefined);
  }, [active, album.lost]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      const foreground = state === 'active';
      setActive(foreground);

      if (!foreground) {
        confirmation.current.cancel();
        report.close();
        ++actionEpoch.current;
        setAction(undefined);
        setPreview(undefined);
        setOpenId(undefined);
      }
    });

    return () => subscription.remove();
  }, [report.close]);

  useEffect(() => {
    setFilter(undefined);
    setUploadOpen(false);
    setOpenId(undefined);
    setDeleteFailed(undefined);
  }, [group, client]);

  useEffect(() => {
    alive.current = true;
    downloads.current = new AbortController();
    confirmation.current.cancel();

    return () => {
      alive.current = false;
      confirmation.current.cancel();
      downloads.current.abort();

      for (const file of files.current) {
        void Promise.resolve(file.delete()).catch(() => {});
      }

      files.current.clear();
    };
  }, [group, client]);

  // Pause network reads on background, but retain a share-sheet file until
  // its explicit share finishes. Unmount/logout still removes all owned files.
  useEffect(() => {
    if (active) downloads.current = new AbortController();
    else downloads.current.abort();
  }, [active]);

  /** Share the measured image loading times during development. */
  async function exportTimings() {
    if (sharing) return;
    setSharing(true);
    const file = new File(Paths.cache, `circleup-image-timings-${Date.now()}.json`);
    files.current.add(file);

    try {
      if (!(await Sharing.isAvailableAsync()))
        throw new Error('Sharing is unavailable on this device.');
      file.create();
      file.write(JSON.stringify(photoTimings.report(), null, 2));
      if (!alive.current) return;

      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: 'Export image timing evidence',
      });
    } catch (error) {
      if (alive.current) album.fail(error);
    } finally {
      files.current.delete(file);
      if (file.exists) file.delete();
      if (alive.current) setSharing(false);
    }
  }

  /** Let the member choose photos to upload. */
  async function pick() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        quality: 1,
        exif: false,
      });

      if (result.canceled || !alive.current) return;
      const chosen: Blob[] = [];
      let problem = '';

      // A file that cannot be sent is left out; the others are still added.
      for (const asset of result.assets) {
        if (!asset.fileSize || asset.fileSize > maxPhotoBytes) {
          problem = 'Choose photos up to 12 MiB.';
        } else if (!['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType ?? '')) {
          problem = 'Choose JPEG, PNG or WebP photos.';
        } else {
          const blob = await (await fetch(asset.uri)).blob();
          // Normalize file-provider MIME to the picker result; the server still validates actual bytes.
          chosen.push(new Blob([blob], { type: asset.mimeType! }));
        }
      }

      if (!alive.current) return;
      album.select(chosen);
      if (problem) album.fail(new Error(problem));
    } catch (e) {
      if (alive.current) album.fail(e);
    }
  }

  /** Open one photo on its own view and load the full approved image. */
  async function viewPhoto(photo: Photo) {
    const signal = downloads.current.signal;
    setPreview(undefined);
    setViewFailed(undefined);
    setOpenId(photo.id);
    if (photo.status !== 'ready') return;

    try {
      const blob = await client.content(group, photo.id, 'download', signal);
      const uri = await dataUrl(blob);
      if (!signal.aborted)
        setPreview({ id: photo.id, uri, caption: photo.caption || 'Shared photo' });
    } catch (e) {
      if (signal.aborted) return;
      const status = (e as { status?: number })?.status;
      if (status === 401) return album.fail(e);
      setViewFailed(status === 404 ? 'gone' : 'failed');
    }
  }

  /** Go back from one photo to its folder. */
  function back() {
    confirmation.current.cancel();
    report.close();
    setPreview(undefined);
    setOpenId(undefined);
    // The photo may have changed while it was open.
    void album.refresh();
  }

  /** Delete after the member agreed, and keep a way to try again if it fails. */
  function remove(id: string) {
    setDeleteFailed(undefined);
    downloads.current.abort();
    downloads.current = new AbortController();
    const operation = downloads.current.signal;

    void album.remove(id).then(result => {
      if (operation.aborted || !alive.current) return;
      if (result === 'done' && openId === id) setOpenId(undefined);
      if (result === 'failed' || result === 'gone') {
        setDeleteFailed({ id, gone: result === 'gone' });
      }
      void folders.refresh();
    });
  }

  /** Ask before deleting, because it cannot be undone. */
  function confirmDelete(photo: Photo) {
    const ticket = confirmation.current.open(active && AppState.currentState === 'active');
    if (ticket === undefined) return;

    const from = folders.items.find(folder => folder.id === photo.folderId)?.name ?? 'the album';

    Alert.alert(
      'Delete this photo?',
      `It goes from ${from} for everyone. You can’t undo this.`,
      [
        { text: 'Keep it', style: 'cancel', onPress: () => confirmation.current.dismiss(ticket) },
        {
          text: 'Delete photo',
          style: 'destructive',
          onPress: () => {
            if (
              !alive.current ||
              !confirmation.current.accept(ticket, active && AppState.currentState === 'active')
            )
              return;
            remove(photo.id);
          },
        },
      ],
      { cancelable: true, onDismiss: () => confirmation.current.dismiss(ticket) },
    );
  }

  /** Save the photo to a temporary file and open the phone's share sheet. */
  async function share(photo: Photo) {
    if (sharing) return;
    setSharing(true);
    let file: File | undefined;
    const signal = downloads.current.signal;

    try {
      if (!(await Sharing.isAvailableAsync()))
        throw new Error('Sharing is unavailable on this device.');
      const blob = await client.content(group, photo.id, 'download', signal);
      const url = await dataUrl(blob);
      if (signal.aborted) return;

      const encoded = url.slice(url.indexOf(',') + 1),
        binary = atob(encoded);

      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      file = new File(Paths.cache, `circleup-${photo.id}-${Date.now()}.webp`);
      files.current.add(file);
      await file.create();
      await file.write(bytes);
      if (signal.aborted) return;

      await Sharing.shareAsync(file.uri, {
        mimeType: 'image/webp',
        dialogTitle: 'Save or share photo',
      });
    } catch (e) {
      if (!signal.aborted) album.photoFail(e);
    } finally {
      if (file) {
        files.current.delete(file);

        try {
          await file.delete();
        } catch {
          /* File may already be removed on logout/background. */
        }
      }

      if (alive.current) setSharing(false);
    }
  }

  const opened = album.items.find(photo => photo.id === openId);
  const folderName =
    folders.items.find(folder => folder.id === filter)?.name ??
    (filter === 'unfiled' ? 'Unfiled' : 'your album');

  /** The result of a delete that did not go through. */
  const deleteNotice = deleteFailed && (
    <View style={styles.card}>
      <Text accessibilityRole="alert" style={styles.title}>
        {deleteFailed.gone ? 'This photo is already gone' : 'We couldn’t delete the photo'}
      </Text>
      <Text style={styles.muted}>
        {deleteFailed.gone
          ? 'Someone deleted it before you did.'
          : 'Check your connection. Nothing you did is lost.'}
      </Text>
      {!deleteFailed.gone && (
        <Pressable
          accessibilityRole="button"
          disabled={!active || album.deleting}
          onPress={() => remove(deleteFailed.id)}
        >
          <Text style={styles.link}>Try again</Text>
        </Pressable>
      )}
    </View>
  );

  /** The folder form, shared by the folder list and the photo view (move). */
  const folderForm = action && canManage && (
    <Sheet title={action.kind === 'create' ? 'New folder' : action.kind === 'rename' ? 'Rename folder'
      : action.kind === 'delete' ? 'Delete folder?' : 'Move photo'} onClose={() => {
      if (!folders.busy) { ++actionEpoch.current; setAction(undefined); }
    }}>
      {action.kind === 'create' && <Text style={styles.muted}>Everyone in this circle can add photos here.</Text>}
      {!!folders.error && <Text accessibilityRole="alert" style={styles.error}>{folders.error}</Text>}
      {(action.kind === 'create' || action.kind === 'rename') && (
        <TextInput
          accessibilityLabel="Folder name"
          style={styles.input}
          value={name}
          maxLength={80}
          editable={!folders.busy}
          onChangeText={setName}
        />
      )}
      {(action.kind === 'create' || action.kind === 'rename') && !name.trim() && (
        <Text style={styles.muted}>Give the folder a name so people can find it.</Text>
      )}
      {action.kind === 'delete' && (
        <Text>Delete this folder? Its photos will be unfiled, not deleted.</Text>
      )}
      {action.kind === 'move' && (
        <>
          <Text>Destination folder</Text>
          {['unfiled', ...folders.items.map(f => f.id)].map(id => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityState={{ selected: destination === id }}
              onPress={() => setDestination(id)}
            >
              <Text style={styles.link}>
                {destination === id ? '✓ ' : ''}
                {id === 'unfiled' ? 'Unfiled' : folders.items.find(f => f.id === id)?.name}
              </Text>
            </Pressable>
          ))}
        </>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={
          folders.busy ||
          ((action.kind === 'create' || action.kind === 'rename') && !name.trim())
        }
        onPress={() => void save()}
      >
        <Text style={styles.link}>
          {folders.busy
            ? 'Saving…'
            : action.kind === 'create'
              ? 'Create folder'
              : action.kind === 'rename'
                ? 'Save folder name'
                : action.kind === 'delete'
                  ? 'Confirm delete folder'
                  : 'Save destination'}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        disabled={folders.busy}
        onPress={() => {
          ++actionEpoch.current;
          setAction(undefined);
        }}
      >
        <Text style={styles.link}>Cancel</Text>
      </Pressable>
    </Sheet>
  );

  if (album.lost) {
    return (
      <View style={styles.card}>
        <Text accessibilityRole="alert" style={styles.title}>
          {album.lost === 'member' ? 'You are no longer a member' : 'This feature is turned off'}
        </Text>
        <Text style={styles.muted}>
          {album.lost === 'member'
            ? 'You left this circle or the owner removed you.'
            : 'Photos are off for this circle.'}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => void album.refresh()}>
          <Text style={styles.link}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  if (openId) {
    return (
      <View style={styles.stack}>
        <Pressable accessibilityRole="button" onPress={back}>
          <Text style={styles.link}>Back to {folderName}</Text>
        </Pressable>
        {!opened || viewFailed === 'gone' ? (
          <View style={styles.card}>
            <Text style={styles.title}>{viewFailed === 'gone' ? 'This photo is gone' : 'This photo is no longer in the list'}</Text>
            <Text style={styles.muted}>{viewFailed === 'gone' ? 'The person who added it deleted it.' : 'The list changed. Go back to find it.'}</Text>
          </View>
        ) : (
          <View style={styles.card}>
            {preview?.id === openId ? (
              <Image
                source={{ uri: preview.uri }}
                accessibilityLabel={preview.caption}
                style={styles.full}
              />
            ) : viewFailed ? (
              <>
                <Text accessibilityRole="alert" style={styles.title}>
                  We couldn’t load the photo
                </Text>
                <Text style={styles.muted}>Check your connection. Nothing you did is lost.</Text>
                <Pressable accessibilityRole="button" onPress={() => void viewPhoto(opened)}>
                  <Text style={styles.link}>Try again</Text>
                </Pressable>
              </>
            ) : (
              <Text style={styles.placeholder}>
                {opened.status === 'rejected'
                  ? 'Photo could not be approved'
                  : opened.status === 'ready'
                    ? 'Loading the photo'
                    : 'Preparing your photo…'}
              </Text>
            )}
            <Text>{opened.caption || 'A shared moment'}</Text>
            {opened.status === 'ready' && (
              <Pressable
                accessibilityRole="button"
                disabled={sharing || !active}
                onPress={() => void share(opened)}
              >
                <Text style={styles.link}>{sharing ? 'Preparing…' : 'Save or share photo'}</Text>
              </Pressable>
            )}
            {canManage && (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={folders.busy}
                  onPress={() => open('move', opened.id)}
                >
                  <Text style={styles.link}>Move photo</Text>
                </Pressable>
                {opened.status === 'ready' && opened.folderId && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={folders.busy}
                    onPress={() => void cover(opened.folderId!, opened.id)}
                  >
                    <Text style={styles.link}>Set as folder cover</Text>
                  </Pressable>
                )}
              </>
            )}
            {mayDelete(opened, canManage) && (
              <Pressable
                accessibilityRole="button"
                disabled={!active || album.deleting}
                onPress={() => confirmDelete(opened)}
              >
                <Text style={styles.link}>{album.deleting ? 'Deleting…' : 'Delete photo'}</Text>
              </Pressable>
            )}
            {opened.status === 'ready' && (
              <Pressable
                accessibilityRole="button"
                disabled={!active}
                onPress={() => report.open(opened.id)}
              >
                <Text style={styles.link}>Report photo</Text>
              </Pressable>
            )}
            {report.photoId === opened.id && (
              <View style={styles.stack}>
                <TextInput
                  accessibilityLabel="Why are you reporting this photo?"
                  placeholder="Why are you reporting this photo?"
                  multiline
                  maxLength={1000}
                  value={report.reason}
                  editable={!report.busy}
                  onChangeText={report.setReason}
                  style={styles.input}
                />
                {!!report.message && (
                  <Text accessibilityRole="alert" style={styles.error}>
                    {report.message}
                  </Text>
                )}
                <Pressable
                  accessibilityRole="button"
                  disabled={report.busy || !report.reason.trim()}
                  onPress={() => void report.send()}
                >
                  <Text style={styles.link}>{report.busy ? 'Sending…' : 'Send report'}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={report.close}>
                  <Text style={styles.link}>Cancel</Text>
                </Pressable>
              </View>
            )}
            {album.deleting && <Text accessibilityLiveRegion="polite">Deleting the photo…</Text>}
          </View>
        )}
        {folderForm}
        {!!folders.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {folders.error}
          </Text>
        )}
        {!!album.error && !deleteFailed && (
          <Text accessibilityRole="alert" style={styles.error}>
            {album.error}
          </Text>
        )}
        {!report.photoId && !!report.message && (
          <Text accessibilityLiveRegion="polite" style={styles.muted}>
            {report.message}
          </Text>
        )}
        {deleteNotice}
      </View>
    );
  }

  return (
    <View style={styles.stack}>
      {photoTimings.enabled && (
        <Pressable
          accessibilityRole="button"
          disabled={sharing || !active}
          onPress={() => void exportTimings()}
        >
          <Text style={styles.link}>Export image timing evidence</Text>
        </Pressable>
      )}
      <Text style={styles.title}>Photos</Text>
      <Text style={styles.muted}>Keep your favourite moments together.</Text>
      <Text style={styles.muted}>Only the uploader or group owner can delete photos.</Text>
      <View style={styles.card}>
        <Text style={styles.title}>Folders</Text>
        <Pressable accessibilityRole="button" onPress={() => navigate()}>
          <Text style={styles.link}>All photos</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => navigate('unfiled')}>
          <Text style={styles.link}>Unfiled</Text>
        </Pressable>
        {canManage && (
          <Pressable
            accessibilityRole="button"
            disabled={folders.busy}
            onPress={() => open('create')}
          >
            <Text style={styles.link}>New folder</Text>
          </Pressable>
        )}
        {folders.loading && <Text>Loading folders…</Text>}
        {folders.error && !action && (
          <Text accessibilityRole="alert" style={styles.error}>
            {folders.error}
          </Text>
        )}
        {!folders.loading && !folders.error && !folders.items.length && (
          <Text>No folders yet.</Text>
        )}
        <View style={styles.grid}>{folders.items.map(folder => (
          <View key={folder.id} style={styles.folderCell}>
            <Pressable accessibilityRole="button" accessibilityLabel={'Open ' + folder.name}
              onPress={() => navigate(folder.id)} style={styles.folderCover}>
            {active && folder.coverPhotoId && (
              <Preview
                photo={{ id: folder.coverPhotoId, status: 'ready' }}
                client={client}
                group={group}
                onError={album.fail}
                small
              />
            )}
            {(!active || !folder.coverPhotoId) && <ImageBackground source={folderArtwork} style={styles.folderArt}
              imageStyle={styles.folderArtImage} accessibilityElementsHidden />}
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => navigate(folder.id)}>
              <Text style={styles.link}>{folder.name}</Text>
            </Pressable>
            {canManage && (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={folders.busy}
                  onPress={() => open('rename', folder.id)}
                >
                  <Text style={styles.link}>Rename folder</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={folders.busy}
                  onPress={() => open('delete', folder.id)}
                >
                  <Text style={styles.link}>Delete folder</Text>
                </Pressable>
                {folder.coverPhotoId && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={folders.busy}
                    onPress={() => void cover(folder.id, null)}
                  >
                    <Text style={styles.link}>Clear folder cover</Text>
                  </Pressable>
                )}
              </>
            )}
          </View>
        ))}</View>
        {folders.next && (
          <Pressable
            accessibilityRole="button"
            disabled={folders.loading}
            onPress={() => void folders.refresh(folders.next)}
          >
            <Text style={styles.link}>Load more folders</Text>
          </Pressable>
        )}
        {folderForm}
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={album.busy}
        onPress={() => setUploadOpen(true)}
        style={[styles.button, styles.add]}
      >
        <Text style={[styles.buttonText, styles.addText]}>Add photos</Text>
      </Pressable>
      {uploadOpen && <Sheet title="Adding photos" onClose={() => { if (!album.busy) setUploadOpen(false); }}>
      <Pressable accessibilityRole="button" disabled={album.busy} onPress={() => void pick()} style={styles.button}>
        <Text style={styles.buttonText}>Choose photos</Text>
      </Pressable>
      <Text style={styles.muted}>JPEG, PNG or WebP · up to 12 MiB</Text>
      {album.queue.map((item, index) => (
        <View key={item.id} style={styles.card}>
          <Text>
            Photo {index + 1} · {(item.blob.size / 1_000_000).toFixed(1)} MB
          </Text>
          {item.state === 'uploading' ? (
            <Text
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: album.progress }}
              accessibilityLiveRegion="polite"
            >
              Uploading {album.progress}%
            </Text>
          ) : item.state === 'failed' ? (
            <Text accessibilityRole="alert" style={styles.error}>
              Didn’t upload. {item.message}
            </Text>
          ) : (
            <Text style={styles.muted}>Waiting</Text>
          )}
          {item.state === 'failed' && (
            <Pressable
              accessibilityRole="button"
              disabled={album.busy}
              onPress={() => void album.upload(item.id)}
            >
              <Text style={styles.link}>Try again</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={album.busy}
            onPress={() => album.unselect(item.id)}
          >
            <Text style={styles.link}>Remove</Text>
          </Pressable>
        </View>
      ))}
      {album.queue.length > 0 && (
        <View style={styles.card}>
          <TextInput
            accessibilityLabel="Photo caption"
            placeholder="Add a caption"
            value={album.caption}
            maxLength={200}
            editable={!album.busy}
            onChangeText={album.setCaption}
            style={styles.input}
          />
          <Pressable
            accessibilityRole="button"
            disabled={album.busy}
            onPress={() => void album.upload()}
            style={styles.button}
          >
            <Text style={styles.buttonText}>
              {album.busy
                ? 'Uploading…'
                : album.queue.length > 1
                  ? `Upload ${album.queue.length} photos`
                  : 'Upload photo'}
            </Text>
          </Pressable>
        </View>
      )}
      {album.error && <Text accessibilityRole="alert" style={styles.error}>{album.error}</Text>}
      <Pressable accessibilityRole="button" disabled={album.busy} onPress={() => setUploadOpen(false)}>
        <Text style={styles.link}>Done</Text>
      </Pressable>
      </Sheet>}
      {album.error && !deleteFailed && (
        <Text accessibilityRole="alert" style={styles.error}>
          {album.error}
        </Text>
      )}
      {!report.photoId && !!report.message && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {report.message}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={album.loading}
        onPress={() => {
          void album.refresh();
          void folders.refresh();
        }}
      >
        <Text style={styles.link}>{album.loading ? 'Loading album…' : 'Refresh album'}</Text>
      </Pressable>
      {deleteNotice}
      {!!album.error && !album.items.length && !album.loading && (
        <View style={styles.card}>
          <Text style={styles.title}>
            We couldn’t load {filter ? 'this folder' : 'the photos'}
          </Text>
          <Text style={styles.muted}>Check your connection. Nothing you did is lost.</Text>
          <Pressable accessibilityRole="button" onPress={() => void album.refresh()}>
            <Text style={styles.link}>Try again</Text>
          </Pressable>
        </View>
      )}
      {!album.items.length && !album.loading && !album.error && (
        <View style={styles.card}>
          <Text style={styles.title}>{filter ? 'This folder is empty' : 'No photos yet'}</Text>
          <Text style={styles.muted}>
            {filter
              ? 'Add photos and everyone in the circle can see them.'
              : 'Add the first ones and they’ll show up here for everyone.'}
          </Text>
        </View>
      )}
      <View style={styles.grid}>
        {album.items.map(photo => (
          <Pressable
            key={photo.id}
            accessibilityRole="button"
            accessibilityLabel={`Open ${photo.caption || 'shared photo'}`}
            disabled={!active}
            onPress={() => void viewPhoto(photo)}
            style={styles.cell}
          >
            {photo.status === 'ready' && active ? (
              <Preview photo={photo} client={client} group={group} onError={album.fail} small />
            ) : (
              <Text style={styles.muted}>…</Text>
            )}
          </Pressable>
        ))}
      </View>
      {album.next && (
        <Pressable
          accessibilityRole="button"
          disabled={album.loading}
          onPress={() => void album.refresh(album.next)}
        >
          <Text style={styles.link}>Load more photos</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  title: { fontSize: 24, fontWeight: '700', color: '#0e1b2d' },
  muted: { color: '#536078', lineHeight: 22 },
  button: { backgroundColor: '#0e1b2d', borderRadius: 10, padding: 16, alignItems: 'center' },
  add: { backgroundColor: '#e5e8ef' },
  addText: { color: '#0e1b2d' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  folderCell: { width: '48%', gap: 4 },
  folderCover: { width: '100%', aspectRatio: 1.45, borderRadius: 12, overflow: 'hidden', backgroundColor: '#f2f3f7' },
  folderArt: { width: '100%', height: '100%' },
  folderArtImage: { borderRadius: 12 },
  cell: {
    width: '31%', aspectRatio: 1, borderRadius: 12,
    overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#f2f3f7',
  },
  full: { width: '100%', height: 360, resizeMode: 'contain' },
  thumb: { width: '100%', height: '100%', resizeMode: 'cover' },
  buttonText: { color: 'white', fontWeight: '600' },
  link: { color: '#0e1b2d', fontWeight: '600', paddingVertical: 10 },
  card: {
    backgroundColor: 'white',
    borderColor: '#e5e8ef',
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 14,
  },
  image: { width: '100%', height: 220, borderRadius: 10, resizeMode: 'cover' },
  placeholder: { paddingVertical: 42, textAlign: 'center', color: '#536078' },
  input: { borderWidth: 1, borderColor: '#e5e8ef', borderRadius: 9, padding: 12 },
  error: { color: '#9E352D', padding: 12, backgroundColor: '#FFF1ED' },
});
