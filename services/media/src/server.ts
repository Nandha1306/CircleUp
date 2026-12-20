import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createMediaPool } from './database.js';
import { assertLocalDemo, demoAccess } from './demo.js';
import { ReservationStore } from './reservations.js';
import { PolicyStore } from './policies.js';
import { FilePrivateObjects } from './objects.js';
import { UploadStore } from './uploads.js';

const demo = process.env.MEDIA_DEMO_MODE === '1';
if (demo) assertLocalDemo();
const pool = demo ? createMediaPool() : undefined;
const store = pool ? new ReservationStore(pool) : undefined;
// The filesystem provider is deliberately composed only in guarded demo mode.
const uploads = pool ? new UploadStore(pool, new FilePrivateObjects(process.env.MEDIA_OBJECT_ROOT ?? '.tmp/media-objects')) : undefined;
const app = createService('media', (app) => register(app, store && pool && uploads ? { store, uploads, policies: new PolicyStore(pool), access: demoAccess } : undefined));
if (store && pool && uploads) {
  pool.on('error', () => app.log.error('Media database connection failed'));
  try {
    await store.ready();
    await uploads.ready();
  } catch {
    await pool.end();
    throw new Error('Media database unavailable or migrations missing. Run pnpm media:db:check and pnpm media:migrate.');
  }
  const { registerSwagger } = await import('./swagger.js');
  registerSwagger(app);
  let cleanup: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (cleanup) return;
    cleanup = store.expireReservations().then(() => uploads.cleanupExpired()).catch(() => {
      app.log.error('Reservation expiry failed; will retry');
    }).finally(() => { cleanup = undefined; });
  }, 30_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await cleanup;
    await pool.end();
  });
}
await app.listen({ port: 8106, host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0' });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void app.close(); });
}
