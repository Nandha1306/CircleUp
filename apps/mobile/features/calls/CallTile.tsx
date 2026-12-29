import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { VideoTrack, type TrackReference } from '@livekit/react-native';
import type { Participant } from '../../../../packages/calls-ui/model';

/** Show one person's picture, name and microphone state. */
export function CallTile({ person, name }: { person: Participant; name: string }) {
  const [track, setTrack] = useState<TrackReference>();
  const { video } = person;

  useEffect(() => {
    if (!video) return;

    video.attach(setTrack);

    return () => video.detach(setTrack);
  }, [video]);

  const microphone = !person.micOn ? 'Muted' : person.speaking ? 'Speaking' : 'Microphone on';

  return (
    <View style={[styles.tile, person.speaking && styles.speaking]}>
      {video && track ? (
        <VideoTrack trackRef={track} style={styles.video} mirror={person.self} />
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
    borderColor: '#e2e3ea',
    borderRadius: 24,
    backgroundColor: '#ffffff',
  },
  speaking: { borderColor: '#ffcc2f', borderWidth: 4 },
  video: { width: '100%', aspectRatio: 4 / 3 },
  avatar: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: '#ffcc2f',
    alignItems: 'center', justifyContent: 'center',
  },
  initial: { color: '#17192f', fontSize: 28, fontWeight: '700' },
  name: { color: '#17192f', fontSize: 16, fontWeight: '600' },
  status: { color: '#5a5e72' },
});
