import type { LocalAudioTrack, LocalVideoTrack, Participant as LiveParticipant } from 'livekit-client';
import type { CallRoom, RoomFactory } from './model';

/** Create a browser room; the LiveKit SDK is downloaded only when a call is joined. */
export const createWebRoom: RoomFactory = async events => {
  const { Room, RoomEvent, Track, createLocalAudioTrack, createLocalVideoTrack } =
    await import('livekit-client');

  const room = new Room();
  let microphone: LocalAudioTrack | undefined;
  let camera: LocalVideoTrack | undefined;
  let closed = false;

  room
    // Remote sound needs an audio element on the page; video is attached by the view.
    .on(RoomEvent.TrackSubscribed, track => {
      if (track.kind === Track.Kind.Audio) document.body.append(track.attach());
      events.changed();
    })
    .on(RoomEvent.TrackUnsubscribed, track => {
      if (track.kind === Track.Kind.Audio) track.detach().forEach(element => element.remove());
      events.changed();
    })
    .on(RoomEvent.Reconnecting, events.reconnecting)
    .on(RoomEvent.Reconnected, events.reconnected)
    .on(RoomEvent.Disconnected, events.disconnected);

  for (const name of [
    RoomEvent.ParticipantConnected,
    RoomEvent.ParticipantDisconnected,
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ActiveSpeakersChanged,
    RoomEvent.AudioPlaybackStatusChanged,
  ]) {
    room.on(name, events.changed);
  }

  /** Describe one LiveKit participant in the controller's terms. */
  const describe = (participant: LiveParticipant) => {
    const publication = participant.getTrackPublication(Track.Source.Camera);
    const video = publication?.isMuted ? undefined : publication?.videoTrack;

    return {
      // Calls puts the user id in the token subject, which becomes the identity.
      id: participant.identity,
      self: participant === room.localParticipant,
      speaking: participant.isSpeaking,
      micOn: participant.isMicrophoneEnabled,
      video: video && {
        /** Show this camera in a video element. */
        attach: (element: unknown) => {
          video.attach(element as HTMLMediaElement);
        },
        /** Stop showing this camera in the element. */
        detach: (element: unknown) => {
          video.detach(element as HTMLMediaElement);
        },
      },
    };
  };

  const adapter: CallRoom = {
    /** Open the signaling and media connection. */
    connect: (url, token) => room.connect(url, token),

    /** Publish the microphone on first use, then only mute and unmute it. */
    async setMicrophone(on) {
      if (!on) {
        await microphone?.mute();
      } else if (microphone) {
        await microphone.unmute();
      } else {
        const track = await createLocalAudioTrack();

        // The permission prompt may be answered after we left: release the device.
        if (closed) return track.stop();

        microphone = track;
        await room.localParticipant.publishTrack(track);
        if (closed) track.stop();
      }
    },

    /** Turning the camera off releases the device, so its light goes out. */
    async setCamera(on) {
      if (!on) {
        if (camera) await room.localParticipant.unpublishTrack(camera, true);
        camera = undefined;
      } else if (!camera) {
        const track = await createLocalVideoTrack();

        if (closed) return track.stop();

        camera = track;
        await room.localParticipant.publishTrack(track);
        if (closed) track.stop();
      }
    },

    /** List ourselves first, then everyone else. */
    participants: () => [room.localParticipant, ...room.remoteParticipants.values()].map(describe),

    /** False when the browser's autoplay rule blocked the sound. */
    canPlayAudio: () => room.canPlaybackAudio,

    /** Resume blocked sound. */
    startAudio: () => room.startAudio(),

    /** Stop every local track, remove audio elements and close the connection. */
    async disconnect() {
      closed = true;
      microphone?.stop();
      camera?.stop();

      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.audioTrackPublications.values()) {
          publication.audioTrack?.detach().forEach(element => element.remove());
        }
      }

      await room.disconnect(true);
    },
  };

  return adapter;
};
