import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { maxPhotoBytes, type MediaClient, type Photo } from '../../../../packages/media-client';
import { photoTimings, enablePhotoTimings } from '../../../../packages/media-client/timing';
import { useAlbum } from '../../../../packages/media-client/useAlbum';
import { useFolders } from '../../../../packages/media-client/useFolders';
import { useReport } from '../../../../packages/media-client/useReport';
import { DeleteConfirmation } from './confirmation';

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
  const [chosen, setChosen] = useState<string>();
  // The newest photo is shown large until another thumbnail is picked.
  const shown = album.items.find(photo => photo.id === chosen) ?? album.items[0];

  useEffect(() => {
    if (!active || album.error) setPreview(undefined);
  }, [active, album.error]);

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
      }
    });

    return () => subscription.remove();
  }, [report.close]);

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

  /** Let the member choose one photo to upload. */
  async function pick() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: false,
        quality: 1,
        exif: false,
      });

      if (result.canceled || !alive.current) return;
      const asset = result.assets[0];
      if (!asset || !asset.fileSize || asset.fileSize > maxPhotoBytes)
        throw new Error('Choose a photo up to 12 MiB.');
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType ?? ''))
        throw new Error('Choose a JPEG, PNG or WebP photo.');
      const response = await fetch(asset.uri);
      const blob = await response.blob();
      if (!alive.current) return;
      // Normalize file-provider MIME to the picker result; the server still validates actual bytes.
      album.select(new Blob([blob], { type: asset.mimeType! }));
    } catch (e) {
      if (alive.current) album.fail(e);
    }
  }

  /** Load the full approved photo into the preview. */
  async function viewPhoto(photo: Photo) {
    const signal = downloads.current.signal;

    try {
      const blob = await client.content(group, photo.id, 'download', signal);
      const uri = await dataUrl(blob);
      if (!signal.aborted)
        setPreview({ id: photo.id, uri, caption: photo.caption || 'Shared photo' });
    } catch (e) {
      if (!signal.aborted) album.fail(e);
    }
  }

  /** Ask before deleting, because it cannot be undone. */
  function confirmDelete(photo: Photo) {
    const ticket = confirmation.current.open(active && AppState.currentState === 'active');
    if (ticket === undefined) return;

    Alert.alert(
      'Delete photo?',
      'Delete this photo from the shared album? You can’t undo this.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => confirmation.current.dismiss(ticket) },
        {
          text: 'Delete photo',
          style: 'destructive',
          onPress: () => {
            if (
              !alive.current ||
              !confirmation.current.accept(ticket, active && AppState.currentState === 'active')
            )
              return;
            if (preview?.id === photo.id) setPreview(undefined);
            downloads.current.abort();
            downloads.current = new AbortController();
            void album.remove(photo.id).finally(() => void folders.refresh());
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
      if (!signal.aborted) album.fail(e);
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
      <Text style={styles.title}>Your shared album</Text>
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
        {folders.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {folders.error}
          </Text>
        )}
        {!folders.loading && !folders.error && !folders.items.length && (
          <Text>No folders yet.</Text>
        )}
        {folders.items.map(folder => (
          <View key={folder.id} style={styles.card}>
            {active && folder.coverPhotoId && (
              <Preview
                photo={{ id: folder.coverPhotoId, status: 'ready' }}
                client={client}
                group={group}
                onError={album.fail}
              />
            )}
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
        ))}
        {folders.next && (
          <Pressable
            accessibilityRole="button"
            disabled={folders.loading}
            onPress={() => void folders.refresh(folders.next)}
          >
            <Text style={styles.link}>Load more folders</Text>
          </Pressable>
        )}
        {action && canManage && (
          <View style={styles.card}>
            {(action.kind === 'create' || action.kind === 'rename') && (
              <TextInput
                accessibilityLabel="Folder name"
                style={styles.input}
                value={name}
                maxLength={80}
                onChangeText={setName}
              />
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
              onPress={() => {
                ++actionEpoch.current;
                setAction(undefined);
              }}
            >
              <Text style={styles.link}>Cancel</Text>
            </Pressable>
          </View>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={album.busy}
        onPress={() => void pick()}
        style={[styles.button, styles.add]}
      >
        <Text style={[styles.buttonText, styles.addText]}>Add photos</Text>
      </Pressable>
      <Text style={styles.muted}>JPEG, PNG or WebP · up to 12 MiB</Text>
      {album.source && (
        <View style={styles.card}>
          <Text>{(album.source.size / 1_000_000).toFixed(1)} MB selected</Text>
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
                ? `Uploading ${album.progress}%`
                : album.error
                  ? 'Retry upload'
                  : 'Upload photo'}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={album.busy}
            onPress={() => album.select()}
          >
            <Text style={styles.link}>Remove selection</Text>
          </Pressable>
        </View>
      )}
      {album.busy && (
        <Text
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: album.progress }}
          accessibilityLiveRegion="polite"
        >
          Uploading {album.progress}%
        </Text>
      )}
      {album.error && (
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
      {!album.items.length && !album.loading && !album.error && (
        <Text style={styles.card}>No photos yet. Add your first shared moment.</Text>
      )}
      {(shown ? [shown] : []).map(photo => (
        <View key={photo.id} style={styles.card}>
          {photo.status === 'ready' && active ? (
            <Preview photo={photo} client={client} group={group} onError={album.fail} />
          ) : (
            <Text style={styles.placeholder}>
              {photo.status === 'rejected'
                ? 'Photo could not be approved'
                : photo.status === 'ready'
                  ? 'Preview paused'
                  : 'Preparing your photo…'}
            </Text>
          )}
          <Text>{photo.caption || 'A shared moment'}</Text>
          {photo.status === 'ready' && (
            <Pressable
              accessibilityRole="button"
              disabled={!active}
              onPress={() => void viewPhoto(photo)}
            >
              <Text style={styles.link}>View photo</Text>
            </Pressable>
          )}
          {photo.status === 'ready' && (
            <Pressable
              accessibilityRole="button"
              disabled={sharing || !active}
              onPress={() => void share(photo)}
            >
              <Text style={styles.link}>{sharing ? 'Preparing…' : 'Save or share photo'}</Text>
            </Pressable>
          )}
          {canManage && (
            <>
              <Pressable
                accessibilityRole="button"
                disabled={folders.busy}
                onPress={() => open('move', photo.id)}
              >
                <Text style={styles.link}>Move photo</Text>
              </Pressable>
              {photo.status === 'ready' && photo.folderId && (
                <Pressable
                  accessibilityRole="button"
                  disabled={folders.busy}
                  onPress={() => void cover(photo.folderId!, photo.id)}
                >
                  <Text style={styles.link}>Set as folder cover</Text>
                </Pressable>
              )}
            </>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={!active || album.deleting}
            onPress={() => confirmDelete(photo)}
          >
            <Text style={styles.link}>{album.deleting ? 'Deleting…' : 'Delete photo'}</Text>
          </Pressable>
          {photo.status === 'ready' && (
            <Pressable
              accessibilityRole="button"
              disabled={!active}
              onPress={() => report.open(photo.id)}
            >
              <Text style={styles.link}>Report photo</Text>
            </Pressable>
          )}
          {report.photoId === photo.id && (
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
        </View>
      ))}
      {album.items.length > 1 && (
        <View style={styles.grid}>
          {album.items.map(photo => (
            <Pressable
              key={photo.id}
              accessibilityRole="button"
              accessibilityLabel={`Show ${photo.caption || 'shared photo'}`}
              accessibilityState={{ selected: photo.id === shown?.id }}
              onPress={() => setChosen(photo.id)}
              style={[styles.cell, photo.id === shown?.id && styles.chosen]}
            >
              {photo.status === 'ready' && active ? (
                <Preview photo={photo} client={client} group={group} onError={album.fail} small />
              ) : (
                <Text style={styles.muted}>…</Text>
              )}
            </Pressable>
          ))}
        </View>
      )}
      <Modal visible={!!preview} animationType="fade" onRequestClose={() => setPreview(undefined)}>
        <View style={{ flex: 1, backgroundColor: '#ffffff', padding: 24, paddingTop: 60 }}>
          <Pressable accessibilityRole="button" onPress={() => setPreview(undefined)}>
            <Text style={styles.link}>Close preview</Text>
          </Pressable>
          {preview && (
            <>
              <Image
                source={{ uri: preview.uri }}
                accessibilityLabel={preview.caption}
                style={{ flex: 1, resizeMode: 'contain' }}
              />
              <Text>{preview.caption}</Text>
            </>
          )}
        </View>
      </Modal>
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
  title: { fontSize: 24, fontWeight: '700', color: '#17192f' },
  muted: { color: '#5a5e72', lineHeight: 22 },
  button: { backgroundColor: '#17192f', borderRadius: 26, padding: 16, alignItems: 'center' },
  add: { backgroundColor: '#ffcc2f' },
  addText: { color: '#17192f' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  cell: {
    width: '23%', aspectRatio: 1, borderRadius: 12, borderWidth: 3, borderColor: 'transparent',
    overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#f2f3f7',
  },
  chosen: { borderColor: '#ffcc2f' },
  thumb: { width: '100%', height: '100%', resizeMode: 'cover' },
  buttonText: { color: 'white', fontWeight: '600' },
  link: { color: '#17192f', fontWeight: '600', paddingVertical: 10 },
  card: {
    backgroundColor: 'white',
    borderColor: '#e2e3ea',
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 14,
  },
  image: { width: '100%', height: 220, borderRadius: 10, resizeMode: 'cover' },
  placeholder: { paddingVertical: 42, textAlign: 'center', color: '#5a5e72' },
  input: { borderWidth: 1, borderColor: '#ffcc2f', borderRadius: 9, padding: 12 },
  error: { color: '#9E352D', padding: 12, backgroundColor: '#FFF1ED' },
});
