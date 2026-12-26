// Bootstrap the listener and providers; this file runs on startup rather than exporting a request handler.
import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createIdentityPool } from './registration/database.js';
import { startIdentity } from './bootstrap.js';

const pool = createIdentityPool();
let providers: Awaited<ReturnType<typeof startIdentity>> | undefined;
pool.on('error', () => console.error('Identity database connection failed'));

try {
  providers = await startIdentity(pool);
  const dependencies = providers.dependencies;
  const app = createService('identity', app => register(app, dependencies));

  app.addHook('onClose', async () => {
    providers?.listener.server.forceShutdown();
    await pool.end();
  });

  await app.listen({
    port: 8101,
    host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0',
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { void app.close(); });
  }
} catch {
  providers?.listener.server.forceShutdown();
  await pool.end();
  throw new Error('Identity startup failed. Check private runtime configuration and dependencies.');
}
