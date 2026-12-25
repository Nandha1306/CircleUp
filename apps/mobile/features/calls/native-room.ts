import { AudioSession, type TrackReference } from '@livekit/react-native';
import {
  Room,
  RoomEvent,
  Track,
  createLocalAudioTrack,
  createLocalVideoTrack,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type Participant as LiveParticipant,
  type TrackPublication,
} from 'livekit-client';
import type { CallRoom, RoomFactory, VideoHandle } from '../../../../packages/calls-ui/model';

/** Receives the camera picture that a tile should show. */
export type ShowTrack = (track: TrackReference | undefined) => void;

// The phone has one audio session, so only the newest room may close it.
let audioOwner: object | undefined;

/** Create a phone room with the same behaviour as the web room. */
export const createNativeRoom: RoomFactory = async events => {
  const room = new Room();
  const handles = new WeakMap<object, VideoHandle>();

  let microphone: LocalAudioTrack | undefined;
  let camera: LocalVideoTrack | undefined;
  let closed = false;
  let audioStarting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  room
    .on(RoomEvent.Reconnecting, events.reconnecting)
    .on(RoomEvent.Reconnected, events.reconnected)
    .on(RoomEvent.Disconnected, events.disconnected);

  for (const name of [
    RoomEvent.ParticipantConnected,
    RoomEvent.ParticipantDisconnected,
    RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnsubscribed,
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ActiveSpeakersChanged,
  ]) {
    room.on(name, events.changed);
  }

  /** Reuse one handle per camera, so the picture does not flicker on every update. */
  function videoHandle(participant: LiveParticipant, publication: TrackPublication): VideoHandle {
    // Keyed by the video itself: a resubscribed camera needs a fresh handle.
    const video = publication.videoTrack!;
    const saved = handles.get(video);

    if (saved) return saved;

    const track: TrackReference = {
      participant,
      publication,
      source: Track.Source.Camera,
    };

    const handle: VideoHandle = {
      attach: show => (show as ShowTrack)(track),
      detach: show => (show as ShowTrack)(undefined),
    };

    handles.set(video, handle);

    return handle;
  }

  /** Describe one LiveKit participant in the controller's terms. */
  function describe(participant: LiveParticipant) {
    const publication = participant.getTrackPublication(Track.Source.Camera);
    const hasVideo = publication?.videoTrack && !publication.isMuted;

    return {
      id: participant.identity,
      self: participant === room.localParticipant,
      speaking: participant.isSpeaking,
      micOn: participant.isMicrophoneEnabled,
      video: hasVideo ? videoHandle(participant, publication) : undefined,
    };
  }

  /** Publish a new track; if that fails, release the device so a retry can work. */
  async function publish(track: LocalAudioTrack | LocalVideoTrack, forget: () => void): Promise<void> {
    try {
      await room.localParticipant.publishTrack(track);
    } catch (error) {
      track.stop();
      forget();
      throw error;
    }

    // The user may have left while the track was being sent.
    if (closed) track.stop();
  }

  /** Stop the devices, then close the call and the phone's audio. */
  async function close(): Promise<void> {
    closed = true;
    microphone?.stop();
    camera?.stop();

    try {
      await room.disconnect(true);
    } finally {
      // Audio that is still opening must finish first, or it would stay open.
      await audioStarting?.catch(() => {});

      if (audioOwner === adapter) {
        audioOwner = undefined;
        await AudioSession.stopAudioSession();
      }
    }
  }

  /** Close only once, however many times leaving is reported. */
  function disconnect(): Promise<void> {
    closing ??= close();
    return closing;
  }

  const adapter: CallRoom = {
    /** Open the phone's audio, then connect to the call. */
    async connect(url, token) {
      if (closed) return;

      try {
        audioOwner = adapter;
        audioStarting = AudioSession.startAudioSession();
        await audioStarting;

        // Connecting after the user left would bring the call back to life.
        if (closed) return;

        await room.connect(url, token);
      } catch (error) {
        // Keep the connection error, even if cleaning up fails too.
        await disconnect().catch(() => {});
        throw error;
      }
    },

    /** Publish the microphone once, then only mute and unmute it. */
    async setMicrophone(on) {
      if (!on) {
        await microphone?.mute();
        return;
      }

      if (microphone) {
        await microphone.unmute();
        return;
      }

      const track = await createLocalAudioTrack();

      // The user may answer the permission prompt after leaving the call.
      if (closed) {
        track.stop();
        return;
      }

      microphone = track;

      await publish(track, () => {
        microphone = undefined;
      });
    },

    /** Release the camera when it is turned off. */
    async setCamera(on) {
      if (!on) {
        const track = camera;
        if (!track) return;

        camera = undefined;

        try {
          await room.localParticipant.unpublishTrack(track, true);
        } finally {
          // The camera light must go out even if the server was not told.
          track.stop();
        }

        return;
      }

      if (camera) return;

      const track = await createLocalVideoTrack({ facingMode: 'user' });

      if (closed) {
        track.stop();
        return;
      }

      camera = track;

      await publish(track, () => {
        camera = undefined;
      });
    },

    /** List ourselves first, then everyone else. */
    participants: () => [room.localParticipant, ...room.remoteParticipants.values()].map(describe),

    // Phones do not have the browser's autoplay block, and remote sound plays by itself.
    canPlayAudio: () => true,
    startAudio: async () => {},

    disconnect,
  };

  return adapter;
};
