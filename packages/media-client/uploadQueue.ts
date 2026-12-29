import type { UploadAttempt } from './index';

/** One chosen file waiting to be uploaded. */
export interface QueuedPhoto {
  id: string;
  blob: Blob;
  attempt: UploadAttempt;
  state: 'waiting' | 'uploading' | 'failed';
  message?: string;
}

/** Send files one at a time. One bad file is marked and the rest still go; lost access stops all. */
export async function sendQueue(
  items: QueuedPhoto[],
  send: (item: QueuedPhoto) => Promise<void>,
  change: (id: string, state: QueuedPhoto['state'] | 'done', message?: string) => void,
  stopped: () => boolean,
) {
  for (const item of items) {
    if (stopped()) return;
    change(item.id, 'uploading');

    try {
      await send(item);
      if (stopped()) return;
      change(item.id, 'done');
    } catch (error) {
      if (stopped()) return;
      const status = (error as { status?: number })?.status ?? 0;
      if ([401, 403, 404].includes(status)) throw error;
      change(item.id, 'failed', error instanceof Error ? error.message : 'Please try again.');
    }
  }
}
