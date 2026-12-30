import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { photoRefusal, type useChatPhoto } from '../../../packages/chat-ui/useChatPhoto';
import type { MediaClient } from '../../../packages/media-client';
import { memberControls } from '../MemberControls';

const { Button } = memberControls;

// Kept in memory: React Native has no object URLs, and a private photo should not be written to disk.
function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Cannot read photo.'));
    reader.readAsDataURL(blob);
  });
}

/** The photo of one message, loaded privately. */
export function ChatPhoto({ client, groupId, photoId, author }: {
  client: MediaClient;
  groupId: string;
  photoId: string;
  author: string;
}) {
  const [uri, setUri] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setUri(undefined);
    setFailed(false);

    void client
      .content(groupId, photoId, 'thumbnail', abort.signal)
      .then(dataUrl)
      .then(value => {
        if (!abort.signal.aborted) setUri(value);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });

    return () => abort.abort();
  }, [client, groupId, photoId]);

  return uri && !failed
    ? <Image
      source={{ uri }}
      accessibilityLabel={'Photo from ' + author}
      resizeMode="contain"
      style={styles.photo}
      onError={() => setFailed(true)}
    />
    : <View style={styles.photo}>
      <Text style={styles.note}>{failed ? 'Photo not available' : 'Loading photo…'}</Text>
    </View>;
}

/** Pick or remove the photo of the next message, and follow its upload. */
export function PhotoDraft({ photo }: { photo: ReturnType<typeof useChatPhoto> }) {
  /** Open the phone's photo library and keep one photo. */
  async function pick() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, exif: false });
      if (result.canceled) return;
      const [asset] = result.assets;

      // Checked before reading, so a very large file is never loaded into memory.
      const refusal = photoRefusal(asset.mimeType ?? '', asset.fileSize ?? 0);
      if (refusal) return photo.fail(refusal);

      const blob = await (await fetch(asset.uri)).blob();
      // Normalize file-provider MIME to the picker result; the server still validates actual bytes.
      photo.choose(new Blob([blob], { type: asset.mimeType! }), asset.fileName || 'Selected photo', asset.uri);
    } catch {
      photo.fail('Could not open that photo. Try again.');
    }
  }

  return <View style={styles.draft}>
    <Button label="Add photo" disabled={false} press={() => void pick()} />
    {photo.chosen ? <>
      {photo.chosen.uri ? <Image
        source={{ uri: photo.chosen.uri }}
        accessibilityLabel={'Chosen photo: ' + photo.chosen.name}
        style={styles.preview}
      /> : null}
      <Text style={styles.note}>The photo is also added to the circle's album.</Text>
      <Button label="Remove photo" disabled={false} press={photo.remove} />
    </> : null}
    <Text accessibilityLiveRegion="polite" style={photo.problem ? styles.problem : styles.note}>
      {photo.problem || photo.status}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  draft: { gap: 8 },
  // A fixed size, so the thread does not move when a photo finishes loading.
  photo: { width: 220, height: 165, maxWidth: '100%', marginTop: 6, justifyContent: 'center' },
  preview: { width: 96, height: 96, borderRadius: 10 },
  note: { color: '#62594d', fontSize: 13 },
  problem: { color: '#8d2922', fontSize: 13 },
});
