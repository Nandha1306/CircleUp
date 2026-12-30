import { MediaStream, type MediaStreamTrack } from '@livekit/react-native-webrtc';

/** Another person's camera, ready for the phone's video view. */
export interface RemotePicture {
  url: string;
  close(): void;
}

/**
 * Show another person's camera through a stream that the app owns.
 *
 * WebRTC frees the videos of a stream it received itself as soon as that camera goes off,
 * on its own thread. The video view lets go of the same video at that moment, and freeing
 * it twice closed the whole app. A stream made here is only ever changed on one thread.
 */
export function openRemotePicture(camera: unknown): RemotePicture {
  const stream = new MediaStream([camera as MediaStreamTrack]);

  return {
    url: stream.toURL(),
    // The camera belongs to the call, so only the stream is released.
    close: () => stream.release(false),
  };
}
