import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createIdentityPool } from './registration/database.js';
import { PostgresRegistrationStore } from './registration/store.js';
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
const store = pool ? new PostgresRegistrationStore(pool, Buffer.from(secret!, 'hex')) : undefined;
const app = createService('identity', (app) => register(app, store ? { store,
  delivery: new FakeOtpMailbox(),
  // Contract-shaped demonstration only. No service should accept this as an authenticated token.
  session: () => ({ accessToken: 'local-identity-fixture-not-a-jwt', expiresIn: 0, tokenType: 'Bearer' }),
} : undefined));
if (pool && store) {
  pool.on('error', () => app.log.error('Identity database connection failed'));
  app.addHook('onClose', async () => { await pool.end(); });
  try { await store.ready(); } catch {
    await app.close();
    throw new Error('Identity database or migration is unavailable');
  }
}
await app.listen({ port: 8101, host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
