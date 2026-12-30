import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A minimal stand-in for React: state lives in slots and each render() reads them again.
const slots = vi.hoisted(() => ({ values: [] as unknown[], at: 0 }));

vi.mock('react', () => {
  const slot = <T>(initial: T) => {
    const index = slots.at++;
    if (!(index in slots.values)) slots.values[index] = initial;

    return index;
  };

  return {
    useState: <T>(initial: T) => {
      const index = slot(initial);
      const set = (value: T | ((old: T) => T)) => {
        slots.values[index] = typeof value === 'function'
          ? (value as (old: T) => T)(slots.values[index] as T)
          : value;
      };

      return [slots.values[index], set];
    },
    useRef: <T>(initial: T) => slots.values[slot({ current: initial })],
    useMemo: <T>(make: () => T) => make(),
    useEffect: () => {},
  };
});

const media = vi.hoisted(() => ({ upload: vi.fn(), get: vi.fn() }));

vi.mock('../packages/media-client', async original => ({
  ...await original<typeof import('../packages/media-client')>(),
  createMediaClient: () => media,
}));

const { useChat } = await import('../packages/chat-ui/useChat');
const { maxPhotoBytes } = await import('../packages/media-client');

const photoId = '00000000-0000-4000-8000-000000000007';
const session = { identity: undefined, access: async () => 'token' };
const post = vi.fn<typeof fetch>();

/** Run the chat hook again, as React would after a change. */
function render() {
  slots.at = 0;

  return useChat(
    { origin: 'https://api.test', groupId: 'g', groupName: 'Friends', session, members: [], version: 0 },
    () => 'key-' + post.mock.calls.length,
    () => false,
  );
}

const jpeg = (size = 3) => new Blob([new Uint8Array(size)], { type: 'image/jpeg' });
const answered = async () => new Response(
  JSON.stringify({ id: 'm1', senderId: 'a', body: 'Look', createdAt: '2027-01-15T12:00:00Z', photoId }),
  { status: 201 },
);
const sentBody = (call: number) => JSON.parse(post.mock.calls[call][1]!.body as string);
const sentKey = (call: number) => (post.mock.calls[call][1]!.headers as Record<string, string>)['Idempotency-Key'];

/** A draft and a picked photo, ready for "Send". */
function compose() {
  render().setDraft('Look');
  render().photo.choose(jpeg(), 'walk.jpg');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', post);
  slots.values = [];
  media.upload.mockReset().mockResolvedValue({ id: photoId, status: 'submitted' });
  media.get.mockReset().mockResolvedValue({ id: photoId, status: 'ready' });
  post.mockReset().mockImplementation(answered);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('photo in the chat', () => {
  it('sends the message only after the photo is ready', async () => {
    media.get.mockResolvedValueOnce({ id: photoId, status: 'submitted' });
    compose();
    const sending = render().send();

    await vi.advanceTimersByTimeAsync(1000);
    expect(post).not.toHaveBeenCalled();
    expect(render().photo.status).toBe('Checking photo…');

    await vi.advanceTimersByTimeAsync(1000);
    await sending;
    expect(sentBody(0)).toEqual({ body: 'Look', photoId });
    expect(render().draft).toBe('');
    expect(render().photo.chosen).toBeUndefined();
  });

  it('sends a photo without text', async () => {
    render().photo.choose(jpeg(), 'walk.jpg');
    await render().send();

    expect(sentBody(0)).toEqual({ body: '', photoId });
  });

  it('keeps the draft and sends nothing when the photo is rejected', async () => {
    media.get.mockResolvedValue({ id: photoId, status: 'rejected' });
    compose();
    await render().send();

    expect(post).not.toHaveBeenCalled();
    expect(render()).toMatchObject({ draft: 'Look', busy: false, error: '', denied: false });
    expect(render().photo.problem).toBe('This photo could not be used. Choose another one.');
    expect(render().photo.chosen?.name).toBe('walk.jpg');
  });

  it('keeps a media refusal away from the chat, which stays open', async () => {
    media.upload.mockRejectedValue(Object.assign(new Error('This album or photo is unavailable.'), { status: 404 }));
    compose();
    await render().send();

    expect(render()).toMatchObject({ draft: 'Look', error: '', denied: false, removed: false });
    expect(render().photo.problem).toBe('This album or photo is unavailable.');
  });

  it('does not upload again when only the message failed', async () => {
    post.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    compose();
    await render().send();
    expect(render().photo.chosen).toBeDefined();

    await render().send();
    expect(media.upload).toHaveBeenCalledTimes(1);
    expect(sentBody(1)).toEqual(sentBody(0));
    expect(sentKey(1)).toBe(sentKey(0));
  });

  it('uses a new key when the photo is removed after a failure', async () => {
    post.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    compose();
    await render().send();

    render().photo.remove();
    await render().send();
    expect(sentBody(1)).toEqual({ body: 'Look' });
    expect(sentKey(1)).not.toBe(sentKey(0));
  });

  it('gives up after a minute and continues on the next send', async () => {
    media.get.mockResolvedValue({ id: photoId, status: 'submitted' });
    compose();
    const sending = render().send();

    await vi.advanceTimersByTimeAsync(62_000);
    await sending;
    expect(post).not.toHaveBeenCalled();
    expect(render().photo.problem).toBe('The photo is still being checked. Try again in a moment.');

    media.get.mockResolvedValue({ id: photoId, status: 'ready' });
    await render().send();
    expect(media.upload).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong type or a too large file before any upload', async () => {
    render().photo.choose(jpeg(maxPhotoBytes + 1), 'big.jpg');
    expect(render().photo.problem).toBe('Choose a photo up to 12 MiB.');
    render().photo.choose(new Blob(['gif'], { type: 'image/gif' }), 'a.gif');
    expect(render().photo.problem).toBe('Choose a JPEG, PNG or WebP image.');

    expect(render().photo.chosen).toBeUndefined();
    await render().send();
    expect(media.upload).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('stops waiting when the photo is removed', async () => {
    media.get.mockResolvedValue({ id: photoId, status: 'submitted' });
    compose();
    const sending = render().send();
    await vi.advanceTimersByTimeAsync(2000);

    render().photo.remove();
    await sending;
    const checks = media.get.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(media.get).toHaveBeenCalledTimes(checks);
    expect(post).not.toHaveBeenCalled();
    expect(render()).toMatchObject({ draft: 'Look', busy: false });
    expect(render().photo.problem).toBe('');
  });

  it('does not clear a photo picked while the message was on its way', async () => {
    let answer!: (response: Response) => void;
    post.mockImplementationOnce(() => new Promise<Response>(resolve => { answer = resolve; }));
    compose();
    const sending = render().send();
    await vi.advanceTimersByTimeAsync(0);

    render().photo.choose(jpeg(), 'next.jpg');
    answer(await answered());
    await sending;

    expect(render().photo.chosen?.name).toBe('next.jpg');
  });
});
