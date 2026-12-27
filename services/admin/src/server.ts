import pg from 'pg';
import { start } from '../../../packages/server/index.js';
import { startPhotoRpc } from './photo-rpc.js';
import { recordPreview } from './photos.js';
import { register } from './routes.js';

const connectionString = process.env.ADMIN_DATABASE_URL;
if (!connectionString) throw new Error('ADMIN_DATABASE_URL is required');

// Without an allowed caller there is no private port, and Media then refuses every photo preview.
if (process.env.ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS?.trim()) {
  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5000 });
  pool.on('error', () => console.error('Admin database unavailable'));

  const photoRpc = await startPhotoRpc((adminId, photoId) => recordPreview(pool, adminId, photoId));

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => photoRpc.server.tryShutdown(() => void pool.end()));
  }
}

// Admin HTTP service on port 8111.
await start('admin', 8111, app => register(app));
