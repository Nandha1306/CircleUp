// Bootstrap the listener and providers; this file runs on startup rather than exporting a request handler.
import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createIdentityPool } from './registration/database.js';
import { PostgresRegistrationRepository } from './registration/repository.js';
import { RegistrationService } from './registration/service.js';
import { FakeOtpMailbox } from './otp-delivery.js';

// Only an explicit local demo gets fixture providers. Normal production startup stays not-ready.
const demo = process.env.IDENTITY_DEMO_MODE === '1';
if (demo && (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production')) {
  throw new Error('Identity fixtures require non-production local mode');
}
const pool = demo ? createIdentityPool() : undefined;
const secret = process.env.IDENTITY_OTP_SECRET;
if (demo && (!secret || !/^[0-9a-f]{64}$/i.test(secret))) {
  if (pool) await pool.end();
  throw new Error('IDENTITY_OTP_SECRET requires 32 random bytes encoded as 64 hexadecimal characters');
}
const registration = pool ? new RegistrationService(new PostgresRegistrationRepository(pool), Buffer.from(secret!, 'hex')) : undefined;
// The registration callback attaches routes using explicit demo providers, or leaves dependency errors visible.
const app = createService('identity', (app) => register(app, registration ? { registration,
  delivery: new FakeOtpMailbox(),
  // Contract-shaped demonstration only. No service should accept this as an authenticated token.
  session: () => ({ accessToken: 'local-identity-fixture-not-a-jwt', expiresIn: 0, tokenType: 'Bearer' }),
} : undefined));
if (pool && registration) {
  // Log a safe idle-pool error and close connections whenever Fastify shuts down.
  pool.on('error', () => app.log.error('Identity database connection failed'));
  app.addHook('onClose', async () => { await pool.end(); });
  // Refuse to start the configured demo if its required schema/policy cannot be used.
  try { await registration.ready(); } catch {
    await app.close();
    throw new Error('Identity database or migration is unavailable');
  }
}
// Local demos bind only to this machine; deployed TLS listeners remain on the private container interface.
await app.listen({ port: 8101, host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0' });
// Stop accepting work and run close hooks when the terminal/container asks the process to stop.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
