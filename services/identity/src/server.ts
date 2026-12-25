// Bootstrap the listener and providers; this file runs on startup rather than exporting a request handler.
import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createIdentityPool } from './registration/database.js';
import { localIdentity } from './bootstrap.js';

// Only an explicit local demo gets fixture providers. Normal production startup stays not-ready.
const demo = process.env.IDENTITY_DEMO_MODE === '1';

if (demo && (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production')) {
  throw new Error('Identity fixtures require non-production local mode');
}

const pool = demo ? createIdentityPool() : undefined;
let providers: Awaited<ReturnType<typeof localIdentity>> | undefined;

try {
  providers = pool ? await localIdentity(pool) : undefined;
} catch (error) {
  await pool?.end();
  throw error;
}

const app = createService('identity', (app) => register(app, providers?.dependencies));

if (pool) {
  // Log a safe idle-pool error and close connections whenever Fastify shuts down.
  pool.on('error', () => app.log.error('Identity database connection failed'));

  app.addHook('onClose', async () => {
    providers?.listener.server.forceShutdown();
    await pool.end();
  });
}

// Local demos bind only to this machine; deployed TLS listeners remain on the private container interface.
try {
  await app.listen({
    port: 8101,
    host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0',
  });
} catch (error) {
  await app.close();
  throw error;
}

// Stop accepting work and run close hooks when the terminal/container asks the process to stop.
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close();
  });
