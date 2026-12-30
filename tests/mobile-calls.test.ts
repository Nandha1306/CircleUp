import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallApi } from '../packages/calls-ui/api';
import type { CallRoom, RoomEvents, RoomFactory } from '../packages/calls-ui/model';

const m = vi.hoisted(() => {
  /** Make a fake camera or microphone track. */
  const track = () => ({
    stop: vi.fn(),
    mute: vi.fn(async () => {}),
    unmute: vi.fn(async () => {}),
  });

  return {
    track,
    startAudio: vi.fn(),
    stopAudio: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    publish: vi.fn(),
    unpublish: vi.fn(),
    audioTrack: vi.fn(),
    videoTrack: vi.fn(),
    remotes: new Map<string, unknown>(),
    local: {} as Record<string, unknown>,
    streams: [] as { tracks: unknown[]; release: ReturnType<typeof vi.fn> }[],
  };
});

vi.mock('../apps/mobile/node_modules/@livekit/react-native', () => ({
  AudioSession: { startAudioSession: m.startAudio, stopAudioSession: m.stopAudio },
}));

vi.mock('../apps/mobile/node_modules/@livekit/react-native-webrtc', () => ({
  MediaStream: class {
    release = vi.fn();

    constructor(readonly tracks: unknown[]) {
      m.streams.push(this);
    }

    /** Name the stream the way the video view asks for it. */
    toURL() {
      return `own-stream-${m.streams.length}`;
    }
  },
}));

vi.mock('livekit-client', () => ({
  Room: class {
    localParticipant = m.local;
    remoteParticipants = m.remotes;
    connect = m.connect;
    disconnect = m.disconnect;

    /** Accept event listeners the way a real room does. */
    on() {
      return this;
    }
  },
  RoomEvent: {},
  Track: { Source: { Camera: 'camera' } },
  createLocalAudioTrack: m.audioTrack,
  createLocalVideoTrack: m.videoTrack,
}));

const events: RoomEvents = {
  changed: () => {},
  reconnecting: () => {},
  reconnected: () => {},
  disconnected: () => {},
};

/** Load the phone room. The variable path keeps React Native types out of the server type check. */
async function createRoom(): Promise<CallRoom> {
  const path = '../apps/mobile/features/calls/native-room';
  const loaded = (await import(path)) as { createNativeRoom: RoomFactory };

  return loaded.createNativeRoom(events);
}

/** A promise that the test finishes by hand, to act in the middle of a wait. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });

  return { promise, resolve };
}

/** Describe a fake participant who may have a camera. */
function participant(identity: string, camera?: object) {
  return {
    identity,
    isSpeaking: false,
    isMicrophoneEnabled: true,
    getTrackPublication: () => camera,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.startAudio.mockResolvedValue(undefined);
  m.stopAudio.mockResolvedValue(undefined);
  m.connect.mockResolvedValue(undefined);
  m.disconnect.mockResolvedValue(undefined);
  m.publish.mockResolvedValue(undefined);
  m.unpublish.mockResolvedValue(undefined);
  m.audioTrack.mockImplementation(async () => m.track());
  m.videoTrack.mockImplementation(async () => m.track());
  m.remotes.clear();
  Object.assign(m.local, participant('me'), { publishTrack: m.publish, unpublishTrack: m.unpublish });
});

describe('phone media room', () => {
  it('stops the microphone, camera and phone audio once when leaving', async () => {
    const microphone = m.track();
    const camera = m.track();
    m.audioTrack.mockResolvedValue(microphone);
    m.videoTrack.mockResolvedValue(camera);
    const room = await createRoom();
    await room.connect('ws://test', 'token');
    await room.setMicrophone(true);
    await room.setCamera(true);

    await Promise.all([room.disconnect(), room.disconnect()]);
    await room.disconnect();

    expect(microphone.stop).toHaveBeenCalled();
    expect(camera.stop).toHaveBeenCalled();
    expect(m.disconnect).toHaveBeenCalledTimes(1);
    expect(m.stopAudio).toHaveBeenCalledTimes(1);
  });

  it.each(['setMicrophone', 'setCamera'] as const)('%s: a permission allowed after leaving stays off', async method => {
    const permission = deferred<ReturnType<typeof m.track>>();
    m.audioTrack.mockReturnValue(permission.promise);
    m.videoTrack.mockReturnValue(permission.promise);
    const room = await createRoom();
    await room.connect('ws://test', 'token');
    const turningOn = room[method](true);

    await room.disconnect();
    const track = m.track();
    permission.resolve(track);
    await turningOn;

    expect(track.stop).toHaveBeenCalled();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it('closes the phone audio and keeps the error when the connection fails', async () => {
    m.connect.mockRejectedValue(new Error('no network'));
    const room = await createRoom();

    await expect(room.connect('ws://test', 'token')).rejects.toThrow('no network');
    await room.disconnect();

    expect(m.stopAudio).toHaveBeenCalledTimes(1);
  });

  it('does not connect when the user leaves while the audio is opening', async () => {
    const audio = deferred();
    m.startAudio.mockReturnValue(audio.promise);
    const room = await createRoom();
    const connecting = room.connect('ws://test', 'token');

    const leaving = room.disconnect();
    audio.resolve();
    await Promise.all([connecting, leaving]);

    expect(m.connect).not.toHaveBeenCalled();
    expect(m.stopAudio).toHaveBeenCalledTimes(1);
  });

  it('closes the audio when the user leaves while connecting', async () => {
    const network = deferred();
    m.connect.mockReturnValue(network.promise);
    const room = await createRoom();
    const connecting = room.connect('ws://test', 'token');

    await room.disconnect();
    network.resolve();
    await connecting;

    expect(m.stopAudio).toHaveBeenCalledTimes(1);
  });

  it('lets an old room finish closing without closing the newer room\'s audio', async () => {
    const closing = deferred();
    m.disconnect.mockReturnValueOnce(closing.promise);
    const old = await createRoom();
    await old.connect('ws://test', 'token');
    const leaving = old.disconnect();

    const next = await createRoom();
    await next.connect('ws://test', 'token');
    closing.resolve();
    await leaving;

    expect(m.stopAudio).not.toHaveBeenCalled();
    await next.disconnect();
    expect(m.stopAudio).toHaveBeenCalledTimes(1);
  });

  it.each(['setMicrophone', 'setCamera'] as const)('%s: a failed publish stops the track and can be retried', async method => {
    const failed = m.track();
    m.audioTrack.mockResolvedValueOnce(failed);
    m.videoTrack.mockResolvedValueOnce(failed);
    m.publish.mockRejectedValueOnce(new Error('refused'));
    const room = await createRoom();

    await expect(room[method](true)).rejects.toThrow('refused');
    await room[method](true);

    expect(failed.stop).toHaveBeenCalled();
    expect(m.publish).toHaveBeenCalledTimes(2);
  });

  it('mutes without a new track and releases the camera when turned off', async () => {
    const microphone = m.track();
    const camera = m.track();
    m.audioTrack.mockResolvedValue(microphone);
    m.videoTrack.mockResolvedValue(camera);
    const room = await createRoom();

    await room.setMicrophone(true);
    await room.setMicrophone(false);
    await room.setMicrophone(true);
    await room.setCamera(true);
    await room.setCamera(false);

    expect(m.audioTrack).toHaveBeenCalledTimes(1);
    expect(microphone.mute).toHaveBeenCalled();
    expect(microphone.unmute).toHaveBeenCalled();
    expect(m.unpublish).toHaveBeenCalledWith(camera, true);
    expect(camera.stop).toHaveBeenCalled();
  });

  it('lists local and remote people and keeps one handle per camera', async () => {
    const publication = { isMuted: false, videoTrack: {} };
    m.remotes.set('friend', participant('friend', publication));
    const room = await createRoom();

    const [self, friend] = room.participants();
    const show = vi.fn();
    friend.video!.attach(show);

    expect(self).toMatchObject({ id: 'me', self: true, micOn: true });
    expect(friend).toMatchObject({ id: 'friend', self: false });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ publication, source: 'camera' }));
    expect(room.participants()[1].video).toBe(friend.video);

    // A resubscribed camera is a new video, so the tile must be told again.
    publication.videoTrack = {};
    expect(room.participants()[1].video).not.toBe(friend.video);

    publication.isMuted = true;
    expect(room.participants()[1].video).toBeUndefined();
  });
});

describe('another person\'s camera on the phone', () => {
  it('shows it through a stream of the app and never releases the camera itself', async () => {
    const path = '../apps/mobile/features/calls/remote-picture';
    const { openRemotePicture } = (await import(path)) as {
      openRemotePicture(camera: unknown): { url: string; close(): void };
    };
    const camera = { id: 'friend-camera' };

    const picture = openRemotePicture(camera);
    const [stream] = m.streams;

    expect(picture.url).toBe('own-stream-1');
    expect(stream.tracks).toEqual([camera]);
    expect(stream.release).not.toHaveBeenCalled();

    picture.close();
    expect(stream.release).toHaveBeenCalledWith(false);
  });
});

describe('call request timeout', () => {
  const session = { access: async () => 'access-token' } as never;

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Fail the way fetch does once the signal is cancelled. */
  const aborted = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  });

  it.each([
    ['headers', async (_url: unknown, init?: RequestInit) => aborted(init!.signal!)],
    ['body', async (_url: unknown, init?: RequestInit) => (
      { ok: true, status: 200, json: () => aborted(init!.signal!) } as unknown as Response
    )],
  ])('cancels a request with slow %s after 10 seconds', async (_part, send) => {
    const api = createCallApi({ origin: '', groupId: 'g', session, fetch: send as typeof fetch });
    const result = expect(api.join('c1')).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });

    await vi.advanceTimersByTimeAsync(10_000);
    await result;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the timer after a normal answer', async () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    const api = createCallApi({ origin: '', groupId: 'g', session, fetch: send });

    await api.end('c1');

    expect(vi.getTimerCount()).toBe(0);
  });
});
