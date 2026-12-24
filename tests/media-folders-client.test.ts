import { describe, expect, it, vi } from 'vitest';
import { createMediaClient } from '../packages/media-client';
import { FolderOperationKeys, ownsGroup } from '../packages/media-client/useFolders';

const group = '00000000-0000-4000-8000-000000000003';
const id = '00000000-0000-4000-8000-000000000004';
const photo = '00000000-0000-4000-8000-000000000005';
const folder = { id, groupId: group, name: 'Trip', coverPhotoId: null, createdAt: '2026-12-24T10:00:00Z' };
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

describe('Folder transport', () => {
  it('constructs authenticated paths and accepts empty move/delete responses', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ items: [folder], nextCursor: 'opaque' }))
      .mockResolvedValueOnce(json(folder))
      .mockResolvedValueOnce(json(folder))
      .mockResolvedValueOnce(json({ ...folder, coverPhotoId: photo }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ items: [] }));
    const client = createMediaClient('/v1', async () => 'token', fetcher);
    const key = 'folder-operation-0001';
    expect((await client.folders(group)).nextCursor).toBe('opaque');
    await client.createFolder(group, ' Trip ', key);
    await client.renameFolder(group, id, 'Trip', key);
    await client.setCover(group, id, photo, key);
    await client.movePhoto(group, photo, null, key);
    await client.deleteFolder(group, id, key);
    await client.list(group, 'cursor+/=', undefined, id);
    expect(fetcher.mock.calls[1][0]).toBe(`/v1/groups/${group}/folders`);
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      method: 'POST', body: '{"name":"Trip"}',
      headers: { Authorization: 'Bearer token', 'Idempotency-Key': key },
      credentials: 'omit', redirect: 'error',
    });
    expect(fetcher.mock.calls[3][0]).toBe(`/v1/groups/${group}/folders/${id}/cover`);
    expect(fetcher.mock.calls[4][1]).toMatchObject({ method: 'PUT', body: '{"folderId":null}' });
    expect(fetcher.mock.calls[6][0]).toBe(`/v1/groups/${group}/photos?limit=25&folderId=${id}&cursor=cursor%2B%2F%3D`);
  });

  it('rejects malformed responses and inputs without trusting returned URLs', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ items: [{ ...folder, groupId: photo }] }));
    const client = createMediaClient('/v1', async () => 'token', fetcher);
    await expect(client.folders(group)).rejects.toMatchObject({ status: 503 });
    await expect(client.createFolder(group, ' ', 'folder-operation-0001')).rejects.toMatchObject({ status: 400 });
    await expect(client.movePhoto(group, photo, 'https://invalid.example', 'folder-operation-0001')).rejects.toMatchObject({ status: 400 });
    await expect(client.list(group, undefined, undefined, '../bad')).rejects.toMatchObject({ status: 400 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not send a mutation cancelled while authorization is pending', async () => {
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>();
    const client = createMediaClient('/v1', async () => { abort.abort(); return 'token'; }, fetcher);
    await expect(client.setCover(group, id, null, 'folder-operation-0001', abort.signal)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('surfaces denied writes without retrying or accepting another folder identity', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 403 }))
      .mockResolvedValueOnce(json({ ...folder, id: photo }));
    const client = createMediaClient('/v1', async () => 'token', fetcher);
    await expect(client.deleteFolder(group, id, 'folder-operation-0001')).rejects.toMatchObject({ status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(client.setCover(group, id, null, 'folder-operation-0002')).rejects.toMatchObject({ status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('Folder presentation state', () => {
  it('requires matching known identities and scopes retry keys to operation and payload', () => {
    expect(ownsGroup(undefined, undefined)).toBe(false);
    expect(ownsGroup(group, photo)).toBe(false);
    expect(ownsGroup(group, group)).toBe(true);
    const keys = new FolderOperationKeys();
    const first = keys.key('move', [group, photo, id]);
    expect(keys.key('move', [group, photo, id])).toBe(first);
    expect(keys.key('move', [group, photo, null])).not.toBe(first);
    expect(keys.key('cover', [group, photo, id])).not.toBe(first);
    keys.complete('move', [group, photo, id]);
    expect(keys.key('move', [group, photo, id])).not.toBe(first);
  });
});
