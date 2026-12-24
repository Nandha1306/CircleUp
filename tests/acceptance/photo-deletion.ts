import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;
type Member = Awaited<ReturnType<Providers['nativeLogin']>>;

/** Check album folders and photo deletion through the gateway, in a new circle that no demo account uses. */
export async function verifyPhotoDeletion(p: Providers, edge: string) {
  const original = globalThis.fetch;
  globalThis.fetch = p.trustedFetch;

  try {
    const owner = await p.nativeLogin();
    const uploader = await p.nativeLogin();
    const other = await p.nativeLogin();

    const group = await p.api(owner, p.urls.groups, '/v1/groups', 'POST', { name: 'Photo deletion' });
    assert.equal(group.status, 201);
    const base = '/v1/groups/' + group.body.id;

    for (const member of [uploader, other]) {
      const invite = await p.api(owner, p.urls.groups, base + '/invites', 'POST', {
        channel: 'email',
        email: member.identity!.email,
      });
      assert.equal(invite.status, 201);

      const joined = await p.api(member, p.urls.groups, '/v1/groups/invites/response', 'POST',
        { decision: 'accept' }, invite.body.link);
      assert.equal(joined.status, 204);
    }

    const photos = base + '/photos';
    const photo = await upload(p, uploader, edge + photos);

    /** Return the photo ids that a member sees in the album. */
    const visible = async (member: Member): Promise<string[]> => {
      const album = await p.api(member, edge, photos);
      assert.equal(album.status, 200);

      return album.body.items.map((item: { id: string }) => item.id);
    };

    /** Ask to delete the photo, reusing the key when a request is repeated. */
    const remove = (member: Member, key: ReturnType<typeof randomUUID>) => p.api(
      member, edge, `${photos}/${photo}`, 'DELETE', undefined, undefined, key,
    );

    assert.ok((await visible(other)).includes(photo));

    await verifyFolders(p, edge, base, owner, other, photo);

    // Only the uploader or the circle owner may delete.
    assert.equal((await remove(other, randomUUID())).status, 403);
    assert.ok((await visible(uploader)).includes(photo));

    // A repeated request must succeed too, because the first answer can be lost.
    const key = randomUUID();
    assert.equal((await remove(uploader, key)).status, 204);
    assert.equal((await remove(uploader, key)).status, 204);

    assert.ok(!(await visible(uploader)).includes(photo));
    assert.ok(!(await visible(other)).includes(photo));

    console.log('PHOTO_DELETION_OK');
  } finally {
    globalThis.fetch = original;
  }
}

/** Check that the owner can manage folders, a member can only read them, and photos survive. */
async function verifyFolders(
  p: Providers, edge: string, base: string, owner: Member, member: Member, photo: string,
) {
  const folders = base + '/folders';

  const created = await p.api(owner, edge, folders, 'POST', { name: 'Trip' });
  assert.equal(created.status, 201);
  const folder = `${folders}/${created.body.id}`;

  assert.equal((await p.api(member, edge, folders, 'POST', { name: 'Not allowed' })).status, 403);
  assert.equal((await p.api(member, edge, folder, 'DELETE')).status, 403);
  assert.equal((await p.api(owner, edge, folder, 'PATCH', { name: 'Summer trip' })).status, 200);

  const move = await p.api(owner, edge, `${base}/photos/${photo}/folder`, 'PUT', { folderId: created.body.id });
  assert.equal(move.status, 204);

  // Only a processed photo can be a cover, so wait for the image worker.
  const deadline = Date.now() + 30_000;
  while ((await p.api(member, edge, `${base}/photos/${photo}`)).body.status !== 'ready') {
    assert.ok(Date.now() < deadline, 'The photo was not processed in time');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal((await p.api(owner, edge, folder + '/cover', 'PUT', { photoId: photo })).status, 200);

  const seen = await p.api(member, edge, folders);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.items[0].name, 'Summer trip');
  assert.equal(seen.body.items[0].coverPhotoId, photo);

  // Deleting a folder must keep its photos.
  assert.equal((await p.api(owner, edge, folder, 'DELETE')).status, 204);
  assert.deepEqual((await p.api(member, edge, folders)).body.items, []);
  const unfiled = await p.api(member, edge, `${base}/photos?folderId=unfiled`);
  assert.ok(unfiled.body.items.some((item: { id: string }) => item.id === photo));

  console.log('ALBUM_FOLDERS_OK');
}

/** Reserve, send and complete one small picture, and return its photo id. */
async function upload(p: Providers, member: Member, url: string): Promise<string> {
  const image = await sharp({
    create: { width: 40, height: 24, channels: 3, background: '#d8c7ad' },
  }).png().toBuffer();

  const authorization = 'Bearer ' + await member.access();

  const reserved = await p.trustedFetch(url, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
      'Idempotency-Key': randomUUID(),
    },
    body: JSON.stringify({ contentType: 'image/png', bytes: image.length }),
  });
  assert.equal(reserved.status, 201);
  const { photoId, uploadToken } = await reserved.json();

  const sent = await p.trustedFetch(`${url}/${photoId}/upload`, {
    method: 'PUT',
    headers: {
      Authorization: authorization,
      'Content-Type': 'image/png',
      'Upload-Token': uploadToken,
    },
    body: image as unknown as BodyInit,
  });
  assert.equal(sent.status, 204);

  const completed = await p.trustedFetch(`${url}/${photoId}/complete`, {
    method: 'POST',
    headers: { Authorization: authorization, 'Idempotency-Key': randomUUID() },
  });
  assert.equal(completed.status, 202);

  return photoId;
}
