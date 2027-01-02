import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { VideoTrack, type TrackReference } from '@livekit/react-native';
import { RTCView } from '@livekit/react-native-webrtc';
import type { Participant } from '../../../../packages/calls-ui/model';
import { openRemotePicture } from './remote-picture';

/** Show the camera of someone else in the call. */
function RemoteVideo({ track }: { track: TrackReference }) {
  const camera = track.publication.videoTrack?.mediaStreamTrack;
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (!camera) return;

    const picture = openRemotePicture(camera);
    setUrl(picture.url);

    return picture.close;
  }, [camera]);

  return <RTCView streamURL={url} objectFit="cover" style={styles.video} />;
}

/** Show one person's picture, name and microphone state. */
export function CallTile({ person, name, compact = false }: { person: Participant; name: string; compact?: boolean }) {
  const [track, setTrack] = useState<TrackReference>();
  const { video } = person;

  useEffect(() => {
    if (!video) return;

    video.attach(setTrack);

    return () => video.detach(setTrack);
  }, [video]);

  const microphone = !person.micOn ? 'Muted' : person.speaking ? 'Speaking' : 'Microphone on';

  return (
    <View style={[styles.tile, compact && styles.compact, person.speaking && styles.speaking]}>
      {video && track ? (
        person.self
          ? <VideoTrack trackRef={track} style={styles.video} mirror />
          : <RemoteVideo track={track} />
      ) : <View style={styles.avatar}>
        <Text style={styles.initial}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>}

      <Text style={styles.name}>{name}</Text>
      <Text style={styles.status}>{microphone}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    padding: 14,
    gap: 6,
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#474b66',
    borderRadius: 24,
    backgroundColor: '#292d48',
  },
  compact: { width: '48%' },
  speaking: { borderColor: '#ffcc2f', borderWidth: 4 },
  video: { width: '100%', aspectRatio: 4 / 3 },
  avatar: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: '#ffcc2f',
    alignItems: 'center', justifyContent: 'center',
  },
  initial: { color: '#17192f', fontSize: 28, fontWeight: '700' },
  name: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  status: { color: '#d6d8e6' },
});
