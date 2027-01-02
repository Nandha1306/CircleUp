import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMediaClient, mayDelete, newAttempt, maxPhotoBytes } from '../packages/media-client';

const group = '00000000-0000-4000-8000-000000000003',
  id = '00000000-0000-4000-8000-000000000004';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('Shared album transport', () => {
  it('offers to delete a photo only to its uploader and the owner', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json({ items: [
      { id, status: 'ready', mine: true },
      { id, status: 'ready', mine: false },
      { id, status: 'ready', mine: 'yes' },
    ] }));
    const client = createMediaClient('https://gateway.example/v1', async () => 'token', transport);
    const [own, foreign, unknown] = (await client.list(group)).items;

    expect(mayDelete(own, false)).toBe(true);
    expect(mayDelete(foreign, false)).toBe(false);
    expect(mayDelete(foreign, true)).toBe(true);
    // An older server says nothing, so the button stays and the server decides.
    expect(unknown).not.toHaveProperty('mine');
    expect(mayDelete(unknown, false)).toBe(true);
  });

  it('uses constructed same-gateway URLs and authenticated no-store content', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ items: [{ id, status: 'ready', downloadUrl: 'https://untrusted.invalid' }] }),
      )
      .mockResolvedValueOnce(
        new Response(new Blob(['bytes'], { type: 'image/webp' }), {
          headers: { 'Content-Type': 'image/webp' },
        }),
      );

    const client = createMediaClient(
      'https://gateway.example/v1',
      async () => 'private-token',
      transport,
    );

    expect((await client.list(group)).items[0]).not.toHaveProperty('downloadUrl');
    await client.content(group, id, 'download');

    expect(transport.mock.calls[1][0]).toBe(
      `https://gateway.example/v1/groups/${group}/photos/${id}/content?variant=download`,
    );

    expect(transport.mock.calls[1][1]).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { Authorization: 'Bearer private-token' },
    });
  });

  it('keeps reservation/completion keys and skips re-upload after an uncertain completion', async () => {
    let uploads = 0;

    class XHR {
      status = 204;
      timeout = 0;
      upload = {
        onprogress: undefined as
          | undefined
          | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void),
      };

      onload?: () => void;
      onerror?: () => void;
      ontimeout?: () => void;
      onabort?: () => void;
      open = vi.fn();
      setRequestHeader = vi.fn();
      abort() {
        this.onabort?.();
      }

      send() {
        uploads++;
        this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
        this.onload?.();
      }
    }

    vi.stubGlobal('XMLHttpRequest', XHR);

    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          photoId: id,
          uploadToken: 'private-upload-token',
          uploadUrl: `/v1/groups/${group}/photos/${id}/upload`,
        }),
      )
      .mockRejectedValueOnce(new Error('Lost completion response'))
      .mockResolvedValueOnce(json({ id, status: 'submitted' }, 202));

    const client = createMediaClient(
        'https://gateway.example/v1',
        async () => 'access-token',
        transport,
      ),
      attempt = newAttempt(),
      blob = new Blob(['jpeg'], { type: 'image/jpeg' }),
      progress = vi.fn();

    await expect(client.upload(group, blob, 'Moment', attempt, progress)).rejects.toThrow();
    await client.upload(group, blob, 'Moment', attempt, progress);
    expect(uploads).toBe(1);
    expect(transport).toHaveBeenCalledTimes(3);

    expect(transport.mock.calls[1][1]?.headers).toMatchObject({
      'Idempotency-Key': attempt.completionKey,
    });

    expect(transport.mock.calls[2][1]?.headers).toMatchObject({
      'Idempotency-Key': attempt.completionKey,
    });

    expect(progress).toHaveBeenLastCalledWith(100);

    await expect(
      client.upload(
        group,
        new Blob(['other'], { type: 'image/jpeg' }),
        'Moment',
        attempt,
        progress,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects cross-origin grants before transmitting bearer or upload tokens', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        photoId: id,
        uploadToken: 'private-upload-token',
        uploadUrl: 'https://untrusted.invalid/upload',
      }),
    );

    const client = createMediaClient(
      'https://gateway.example/v1',
      async () => 'access-token',
      transport,
    );

    await expect(
      client.upload(group, new Blob(['jpeg'], { type: 'image/jpeg' }), '', newAttempt(), () => {}),
    ).rejects.toThrow();

    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('surfaces revoked access and denies non-approved response formats and oversized selections', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(
        new Response('original', { headers: { 'Content-Type': 'image/jpeg' } }),
      );

    const client = createMediaClient(
      'https://gateway.example/v1',
      async () => 'access-token',
      transport,
    );

    await expect(client.content(group, id, 'download')).rejects.toMatchObject({ status: 404 });
    await expect(client.content(group, id, 'download')).rejects.toThrow();

    await expect(
      client.upload(
        group,
        new Blob([new Uint8Array(maxPhotoBytes + 1)], { type: 'image/jpeg' }),
        '',
        newAttempt(),
        () => {},
      ),
    ).rejects.toMatchObject({ status: 413 });
  });

  it('sends constructed DELETE with a stable key and accepts an empty 204 response', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    const client = createMediaClient(
        'https://gateway.example/v1',
        async () => 'access-token',
        transport,
      ),
      key = 'delete-operation-0001';

    await client.remove(group, id, key);
    await client.remove(group, id, key);
    expect(transport).toHaveBeenCalledTimes(2);

    for (const [, init] of transport.mock.calls) {
      expect(init?.method).toBe('DELETE');

      expect(init?.headers).toMatchObject({
        Authorization: 'Bearer access-token',
        'Idempotency-Key': key,
      });
    }

    expect(transport.mock.calls[0][0]).toBe(
      `https://gateway.example/v1/groups/${group}/photos/${id}`,
    );
  });

  it('validates delete keys and never transports after an abort during authorization', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      createMediaClient('/v1', async () => 'token', transport).remove(group, id, 'short-key'),
    ).rejects.toMatchObject({ status: 400 });

    const controller = new AbortController();

    const client = createMediaClient(
      '/v1',
      async () => {
        controller.abort();
        return 'token';
      },
      transport,
    );

    await expect(
      client.remove(group, id, 'delete-operation-0002', controller.signal),
    ).rejects.toThrow();

    expect(transport).not.toHaveBeenCalled();
  });

  it('invalidates a list response that finishes after deletion', async () => {
    let finishList!: (response: Response) => void;

    const transport = vi.fn<typeof fetch>().mockImplementation(input =>
      String(input).includes('/photos?')
        ? new Promise(resolve => {
            finishList = resolve;
          })
        : Promise.resolve(new Response(null, { status: 204 })),
    );

    const client = createMediaClient('/v1', async () => 'access-token', transport);
    const pending = client.list(group);
    await Promise.resolve();
    await client.remove(group, id, 'delete-operation-0003');
    finishList(json({ items: [{ id, status: 'ready' }] }));
    await expect(pending).rejects.toThrow();
  });
});

describe('Photo reports', () => {
  it('posts to the report address and explains a repeat or a daily limit', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id }, 201))
      .mockResolvedValueOnce(json({ code: 'ALREADY_REPORTED' }, 409))
      .mockResolvedValueOnce(json({ code: 'TOO_MANY_REPORTS' }, 429));

    const client = createMediaClient('/v1', async () => 'private-token', transport);
    const key = newAttempt().reservationKey;

    await client.report(id, '  Not mine  ', key);

    expect(transport.mock.calls[0][0]).toBe('/v1/reports');
    expect(transport.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ targetType: 'photo', targetId: id, reason: 'Not mine' }),
    });

    await expect(client.report(id, 'Again', key)).rejects.toMatchObject({
      code: 'ALREADY_REPORTED',
    });
    await expect(client.report(id, 'Again', key)).rejects.toMatchObject({
      code: 'TOO_MANY_REPORTS',
    });

    await expect(client.report(id, '   ', key)).rejects.toMatchObject({ status: 400 });
    await expect(client.report('bad', 'Reason', key)).rejects.toMatchObject({ status: 400 });
    expect(transport).toHaveBeenCalledTimes(3);
  });
});
