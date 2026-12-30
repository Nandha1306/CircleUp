import { photoTimings, type PhotoTimings } from './timing';
import { createWebClient } from '../realtime-client/web';
import { createNativeClient } from '../realtime-client/native';
import type { PlatformOptions } from '../realtime-client/transport';
import { ConditionalSnapshots } from '../realtime-client/snapshots';

// Shared web/native transport. Session credentials stay in memory and are sent
// only to constructed paths on the configured gateway, never server-returned URLs.
export interface Photo {
  id: string;
  status: 'reserved' | 'submitted' | 'ready' | 'rejected';
  caption?: string;
  folderId?: string | null;
  /** False when somebody else uploaded it. Missing from an older server. */
  mine?: boolean;
}
export interface MediaFolder {
  id: string;
  groupId: string;
  name: string;
  coverPhotoId: string | null;
  createdAt: string;
}
export interface FolderPage {
  items: MediaFolder[];
  nextCursor?: string;
}
export interface PhotoPage {
  items: Photo[];
  nextCursor?: string;
}
export interface UploadAttempt {
  reservationKey: string;
  completionKey: string;
  grant?: { photoId: string; uploadToken: string };
  uploaded?: boolean;
  source?: Blob;
  group?: string;
  caption?: string;
}

/** An error with a safe message that can be shown to the member. */
export class MediaClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const maxPhotoBytes = 12 * 1024 * 1024;

/** Create the keys that make repeating one upload safe. */
export const newAttempt = (): UploadAttempt => {
  const key = () =>
    globalThis.crypto?.randomUUID?.() ??
    `photo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

  return { reservationKey: key(), completionKey: key() };
};

/** Turn a status code into a message the member can act on. */
function error(status: number) {
  return new MediaClientError(
    status,
    'MEDIA_REQUEST_FAILED',
    status === 401
      ? 'Your session expired. Sign in again.'
      : status === 403 || status === 404
        ? 'This album or photo is unavailable, or you do not have permission to change it.'
        : status === 413
          ? 'This photo exceeds the upload limit.'
          : status === 415
            ? 'Choose a JPEG, PNG or WebP image.'
            : status === 409
              ? 'This item changed. Refresh the album and try again.'
              : 'Cannot finish this request. Check your connection and retry.',
  );
}

/** Check a photo from the server and keep only the known fields. */
function photo(value: unknown): Photo {
  const v = value as Photo;
  if (
    !v ||
    !uuid.test(v.id) ||
    !['reserved', 'submitted', 'ready', 'rejected'].includes(v.status) ||
    (v.caption !== undefined && typeof v.caption !== 'string')
  )
    throw error(503);
  if (v.folderId !== undefined && v.folderId !== null && !uuid.test(v.folderId)) throw error(503);
  return {
    id: v.id,
    status: v.status,
    ...(v.caption ? { caption: v.caption } : {}),
    ...(v.folderId !== undefined ? { folderId: v.folderId } : {}),
    ...(typeof v.mine === 'boolean' ? { mine: v.mine } : {}),
  };
}

/** Offer "Delete photo" only to the uploader and the circle owner. The server decides in the end. */
export function mayDelete(photo: Photo, owner: boolean): boolean {
  return owner || photo.mine !== false;
}

/** Check a folder from the server and confirm it belongs to this circle. */
function folder(value: unknown, group: string): MediaFolder {
  const v = value as MediaFolder;
  if (
    !v ||
    !uuid.test(v.id) ||
    v.groupId !== group ||
    typeof v.name !== 'string' ||
    !v.name.trim() ||
    v.name.length > 80 ||
    (v.coverPhotoId !== null && !uuid.test(v.coverPhotoId)) ||
    typeof v.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(v.createdAt))
  )
    throw error(503);
  return {
    id: v.id,
    groupId: v.groupId,
    name: v.name,
    coverPhotoId: v.coverPhotoId,
    createdAt: v.createdAt,
  };
}

/** Trim a folder name and check its length. */
function folderName(name: string) {
  const value = name.trim();
  if (!value || value.length > 80)
    throw new MediaClientError(
      400,
      'INVALID_FOLDER_NAME',
      'Enter a folder name of 1 to 80 characters.',
    );
  return value;
}

function validKey(key: string) {
  if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw error(400);
}

/** Create the album client shared by the web and mobile apps. */
export function createMediaClient(
  baseUrl: string,
  authorize: () => Promise<string>,
  transport: typeof fetch = fetch,
  timings: PhotoTimings = photoTimings,
  live?: { platform: 'web' | 'mobile'; origin: string; socketUrl: string },
) {
  const root = baseUrl.replace(/\/$/, '');
  const snapshots = new ConditionalSnapshots();

  /** Build the photos path from a checked circle ID. */
  const groupPath = (group: string) => {
    if (!uuid.test(group)) throw error(400);
    return `/groups/${group}/photos`;
  };

  /** Build the folder path from checked IDs. */
  const folderPath = (group: string, id?: string) => {
    if (!uuid.test(group) || (id !== undefined && !uuid.test(id))) throw error(400);
    return `/groups/${group}/folders${id ? '/' + id : ''}`;
  };

  /** Build one photo's path from checked IDs. */
  const photoPath = (group: string, id: string) => {
    if (!uuid.test(id)) throw error(400);
    return `${groupPath(group)}/${id}`;
  };

  /** Send one signed-in request with a time limit and safe errors. */
  async function call(
    path: string,
    method = 'GET',
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
  ) {
    const token = await authorize();
    if (signal?.aborted) throw error(0);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    const cancel = () => abort.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) abort.abort();

    try {
      if (method === 'GET') {
        return await snapshots.json(
          root + path,
          {
            method,
            signal: abort.signal,
            credentials: 'omit',
            redirect: 'error',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          },
          transport,
        );
      }

      const response = await transport(root + path, {
        method,
        signal: abort.signal,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

      if (!response.ok) {
        if (response.status === 503 && (path.includes('/folders') || path.includes('/folder')))
          throw new MediaClientError(
            503,
            'FOLDERS_UNAVAILABLE',
            'Media folders are unavailable. Please try again later.',
          );
        throw error(response.status);
      }

      if (response.status === 204 || method === 'DELETE') return undefined;
      return await response.json();
    } catch (e) {
      if (e instanceof MediaClientError) throw e;
      throw error((e as { status?: number } | null)?.status ?? 0);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** Record when a photo becomes ready, for the timing evidence. */
  function observe(group: string, item: Photo) {
    if (item.status === 'rejected') timings.fail(item.id, 'rejected');

    if (item.status === 'ready') {
      timings.mark(item.id, 'processedReady');

      if (timings.claimProbe(item.id)) {
        void api
          .content(group, item.id, 'download', timings.signal(item.id))
          .catch(() => timings.fail(item.id, 'download-failed'));
      }
    }

    return item;
  }

  const api = {
    /** Reload the album when the circle's live feed reports a change. */
    watch(group: string, callbacks: Pick<PlatformOptions, 'snapshot' | 'apply' | 'clear'>) {
      if (!live) return;
      const make = live.platform === 'web' ? createWebClient : createNativeClient;

      const feed = make({
        ...callbacks,
        actorKey: newAttempt().reservationKey,
        apiOrigin: live.origin,
        socketUrl: live.socketUrl,
        token: authorize,
        fetch: transport,
      });

      feed.subscribe(group);
      feed.connect();
      return () => feed.close();
    },

    /** Load one page of photos, optionally from one folder. */
    async list(
      group: string,
      cursor?: string,
      signal?: AbortSignal,
      folderId?: string,
    ): Promise<PhotoPage> {
      if (folderId !== undefined && folderId !== 'unfiled' && !uuid.test(folderId))
        throw error(400);

      const value = await call(
        groupPath(group) +
          '?limit=25' +
          (folderId ? '&folderId=' + encodeURIComponent(folderId) : '') +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        'GET',
        undefined,
        undefined,
        signal,
      );

      if (
        !value ||
        !Array.isArray(value.items) ||
        value.items.length > 100 ||
        (value.nextCursor !== undefined && typeof value.nextCursor !== 'string')
      )
        throw error(503);
      return {
        items: value.items.map((item: unknown) => observe(group, photo(item))),
        ...(value.nextCursor ? { nextCursor: value.nextCursor } : {}),
      };
    },

    /** Load one page of folders. */
    async folders(group: string, cursor?: string, signal?: AbortSignal): Promise<FolderPage> {
      const value = await call(
        folderPath(group) + '?limit=25' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        'GET',
        undefined,
        undefined,
        signal,
      );

      if (
        !value ||
        !Array.isArray(value.items) ||
        value.items.length > 100 ||
        (value.nextCursor !== undefined &&
          (typeof value.nextCursor !== 'string' || value.nextCursor.length > 300))
      )
        throw error(503);
      return {
        items: value.items.map((item: unknown) => folder(item, group)),
        ...(value.nextCursor ? { nextCursor: value.nextCursor } : {}),
      };
    },

    /** Create a folder. The key makes a repeated request safe. */
    async createFolder(group: string, name: string, key: string, signal?: AbortSignal) {
      validKey(key);
      const path = folderPath(group);
      const body = { name: folderName(name) };
      snapshots.clear();

      try {
        return folder(await call(path, 'POST', body, key, signal), group);
      } finally {
        snapshots.clear();
      }
    },

    /** Rename a folder. */
    async renameFolder(group: string, id: string, name: string, key: string, signal?: AbortSignal) {
      validKey(key);
      const path = folderPath(group, id);
      const body = { name: folderName(name) };
      snapshots.clear();

      try {
        const result = folder(await call(path, 'PATCH', body, key, signal), group);
        if (result.id !== id) throw error(503);
        return result;
      } finally {
        snapshots.clear();
      }
    },

    /** Delete a folder. Its photos become unfiled and are not deleted. */
    async deleteFolder(group: string, id: string, key: string, signal?: AbortSignal) {
      validKey(key);
      const path = folderPath(group, id);
      snapshots.clear();

      try {
        await call(path, 'DELETE', undefined, key, signal);
      } finally {
        snapshots.clear();
      }
    },

    /** Set a folder's cover photo, or clear it with null. */
    async setCover(
      group: string,
      id: string,
      photoId: string | null,
      key: string,
      signal?: AbortSignal,
    ) {
      validKey(key);
      if (photoId !== null && !uuid.test(photoId)) throw error(400);
      const path = folderPath(group, id) + '/cover';
      snapshots.clear();

      try {
        const result = folder(await call(path, 'PUT', { photoId }, key, signal), group);
        if (result.id !== id) throw error(503);
        return result;
      } finally {
        snapshots.clear();
      }
    },

    /** Move a photo to a folder, or unfile it with null. */
    async movePhoto(
      group: string,
      id: string,
      folderId: string | null,
      key: string,
      signal?: AbortSignal,
    ) {
      validKey(key);
      if (folderId !== null && !uuid.test(folderId)) throw error(400);
      const path = photoPath(group, id) + '/folder';
      snapshots.clear();

      try {
        await call(path, 'PUT', { folderId }, key, signal);
      } finally {
        snapshots.clear();
      }
    },

    /** Load one photo's current details. */
    async get(group: string, id: string, signal?: AbortSignal) {
      return observe(
        group,
        photo(await call(photoPath(group, id), 'GET', undefined, undefined, signal)),
      );
    },

    /** Delete a photo. The key makes a repeated request safe. */
    async remove(group: string, id: string, key: string, signal?: AbortSignal) {
      if (!uuid.test(group) || !uuid.test(id)) throw error(400);
      if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw error(400);
      snapshots.clear();

      try {
        await call(photoPath(group, id), 'DELETE', undefined, key, signal);
      } finally {
        snapshots.clear();
      }
    },

    /** Report a photo to the admins. The key makes a repeated request safe. */
    async report(photoId: string, reason: string, key: string, signal?: AbortSignal) {
      validKey(key);
      const text = reason.trim();
      if (!uuid.test(photoId) || !text || text.length > 1000) throw error(400);

      try {
        const body = { targetType: 'photo', targetId: photoId, reason: text };
        await call('/reports', 'POST', body, key, signal);
      } catch (e) {
        const status = e instanceof MediaClientError ? e.status : 0;
        if (status === 409)
          throw new MediaClientError(409, 'ALREADY_REPORTED', 'You already reported this photo.');
        if (status === 429)
          throw new MediaClientError(
            429,
            'TOO_MANY_REPORTS',
            'You sent many reports today. Try again tomorrow.',
          );
        throw e;
      }
    },

    /** Download the private thumbnail or full photo. */
    async content(
      group: string,
      id: string,
      variant: 'thumbnail' | 'download',
      signal?: AbortSignal,
    ) {
      const token = await authorize();
      const abort = new AbortController();
      const cancel = () => abort.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) abort.abort();
      const timer = setTimeout(cancel, 15000);

      try {
        const response = await transport(
          root + photoPath(group, id) + '/content?variant=' + variant,
          {
            headers: { Authorization: `Bearer ${token}` },
            credentials: 'omit',
            cache: 'no-store',
            redirect: 'error',
            signal: abort.signal,
          },
        );

        if (!response.ok) throw error(response.status);
        if (response.headers.get('content-type')?.split(';')[0] !== 'image/webp') throw error(503);
        const blob = await response.blob();
        if (blob.size > maxPhotoBytes) throw error(503);
        timings.mark(id, variant === 'thumbnail' ? 'thumbnailReceived' : 'fullFileReceived');
        return blob;
      } catch (e) {
        if (e instanceof MediaClientError) throw e;
        throw error(0);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    },

    /** Reserve, send and complete an upload, continuing from a failed attempt. */
    async upload(
      group: string,
      blob: Blob,
      caption: string,
      attempt: UploadAttempt,
      progress: (value: number) => void,
      signal?: AbortSignal,
    ) {
      if (
        !['image/jpeg', 'image/png', 'image/webp'].includes(blob.type) ||
        !blob.size ||
        blob.size > maxPhotoBytes
      )
        throw error(blob.size > maxPhotoBytes ? 413 : 415);
      if (
        attempt.source &&
        (attempt.source !== blob || attempt.group !== group || attempt.caption !== caption)
      )
        throw error(409);
      attempt.source = blob;
      attempt.group = group;
      attempt.caption = caption;
      if (caption.length > 200)
        throw new MediaClientError(
          400,
          'INVALID_CAPTION',
          'Use a caption of up to 200 characters.',
        );
      timings.begin(attempt, blob.size, signal);

      try {
        if (!attempt.grant) {
          const grant = await call(
            groupPath(group),
            'POST',
            { bytes: blob.size, contentType: blob.type, ...(caption ? { caption } : {}) },
            attempt.reservationKey,
            signal,
          );

          if (
            !grant ||
            !uuid.test(grant.photoId) ||
            typeof grant.uploadToken !== 'string' ||
            grant.uploadToken.length < 16 ||
            grant.uploadUrl !== `/v1${photoPath(group, grant.photoId)}/upload`
          )
            throw error(503);
          attempt.grant = { photoId: grant.photoId, uploadToken: grant.uploadToken };
        }

        timings.bind(attempt, attempt.grant.photoId);

        if (!attempt.uploaded) {
          const token = await authorize();

          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            const cancel = () => xhr.abort();
            xhr.open('PUT', root + photoPath(group, attempt.grant!.photoId) + '/upload');
            xhr.timeout = 60000;
            xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            xhr.setRequestHeader('Upload-Token', attempt.grant!.uploadToken);
            xhr.setRequestHeader('Content-Type', blob.type);

            xhr.upload.onprogress = e => {
              if (e.lengthComputable)
                progress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
            };

            const cleanup = () => signal?.removeEventListener('abort', cancel);

            xhr.onload = () => {
              cleanup();
              if (xhr.status === 204) {
                attempt.uploaded = true;
                timings.mark(attempt.grant!.photoId, 'uploadAccepted');
                resolve();
              } else reject(error(xhr.status));
            };

            xhr.onerror =
              xhr.ontimeout =
              xhr.onabort =
                () => {
                  cleanup();
                  reject(error(0));
                };

            signal?.addEventListener('abort', cancel, { once: true });

            if (signal?.aborted) {
              cleanup();
              reject(error(0));
              return;
            }

            xhr.send(blob);
          });
        }

        const result = photo(
          await call(
            photoPath(group, attempt.grant.photoId) + '/complete',
            'POST',
            undefined,
            attempt.completionKey,
            signal,
          ),
        );

        timings.mark(result.id, 'completionAccepted');
        progress(100);
        return result;
      } catch (failure) {
        timings.failAttempt(attempt);
        throw failure;
      }
    },
  };

  return api;
}

export type MediaClient = ReturnType<typeof createMediaClient>;
