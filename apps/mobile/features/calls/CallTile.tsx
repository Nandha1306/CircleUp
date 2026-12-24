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

  const microphone = !person.micOn
    ? 'Muted'
    : person.speaking
      ? 'Speaking'
      : 'Microphone on';

  return (
    <View style={[styles.tile, person.speaking && styles.speaking]}>
      {video && track
        ? (
          <VideoTrack
            trackRef={track}
            style={styles.video}
            mirror={person.self}
          />
        )
        : <Text style={styles.avatar}>{name.slice(0, 1)}</Text>}

      <Text style={styles.name}>{name}</Text>
      <Text>{microphone}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    padding: 14,
    gap: 6,
    borderWidth: 2,
    borderColor: '#ded1bf',
    borderRadius: 16,
  },
  speaking: { borderColor: '#38533f' },
  video: { width: '100%', aspectRatio: 4 / 3 },
  avatar: { fontSize: 32, textAlign: 'center' },
  name: { fontSize: 16, fontWeight: '600' },
});
