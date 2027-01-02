import { expect, it } from 'vitest';
import { newAttempt } from '../packages/media-client';
import { sendQueue, type QueuedPhoto } from '../packages/media-client/uploadQueue';

const items = (...ids: string[]): QueuedPhoto[] =>
  ids.map(id => ({ id, blob: new Blob(), attempt: newAttempt(), state: 'waiting' }));

it('marks a failed file and still sends the rest', async () => {
  const seen: string[] = [];

  await sendQueue(
    items('a', 'b'),
    async item => {
      if (item.id === 'a') throw new Error('offline');
    },
    (id, state) => seen.push(id + ':' + state),
    () => false,
  );

  expect(seen).toEqual(['a:uploading', 'a:failed', 'b:uploading', 'b:done']);
});

it('stops the whole queue when access is lost', async () => {
  const sent: string[] = [];

  await expect(
    sendQueue(
      items('a', 'b'),
      async item => {
        sent.push(item.id);
        throw Object.assign(new Error('gone'), { status: 404 });
      },
      () => {},
      () => false,
    ),
  ).rejects.toThrow('gone');
  expect(sent).toEqual(['a']);
});
